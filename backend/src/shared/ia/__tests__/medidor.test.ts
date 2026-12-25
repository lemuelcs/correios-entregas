/**
 * As consultas HTTP pagas (Seu Rastreio, PacoteVicio, CWS) passam pelo `ia.meter()` do `@tevunia/ia`: uma unidade por
 * consulta, sucesso e falha, sem dado pessoal. Sem rede e sem banco: `fetch` falso e razão em memória.
 */
import os from 'os';
import path from 'path';
import { mkdtempSync } from 'fs';
import type { LedgerStore, UsageRecord } from '@tevunia/ia';
import { CwsClient } from '../../../integrations/correios-cws/cws.client';
import { PacoteVicioClient } from '../../../integrations/seu-rastreio/pacotevicio.client';
import { RastreioError, SeuRastreioClient } from '../../../integrations/seu-rastreio/rastreio.client';
import { criarIaDoCorreios, type CorreiosIa } from '../instancia';
import { criarMedidor, CONSULTAS_MEDIDAS, FN_CEP, FN_RASTREIO, semMedir } from '../medidor';

class RazaoEmMemoria implements LedgerStore {
  registros: UsageRecord[] = [];
  async insert(registro: UsageRecord): Promise<void> {
    this.registros.push(registro);
  }
  async claimPending(): Promise<UsageRecord[]> {
    return [];
  }
  async markDelivered(): Promise<void> {}
  async countPending(): Promise<number> {
    return this.registros.length;
  }
}

const CODIGO = 'AA123456785BR';
const CEP = '70040010';
const TOKEN = 'token-secreto-de-teste';

function criar(env: Record<string, string | undefined> = {}) {
  const razao = new RazaoEmMemoria();
  const estado = mkdtempSync(path.join(os.tmpdir(), 'correios-medidor-teste-'));
  const correios: CorreiosIa = criarIaDoCorreios(
    { JWT_SECRET: 'x'.repeat(40), IA_STATE_DIR: estado, ...env },
    { ledger: razao },
  );
  const medidor = criarMedidor(async () => correios.ia);
  return { correios, razao, medidor };
}

const json = (status: number, corpo?: unknown) =>
  (async () => new Response(corpo === undefined ? '' : JSON.stringify(corpo), { status })) as unknown as typeof fetch;

/** Nada do que é pessoal ou do pedido pode ir para o razão. */
function semDadoPessoal(registros: UsageRecord[]): void {
  const texto = JSON.stringify(registros);
  for (const proibido of [CODIGO, CEP, TOKEN, 'Destinatário', 'Rua ', 'CPF']) expect(texto).not.toContain(proibido);
}

/**
 * Os SKUs de consulta entram na tabela do pacote (0.5.0) SEM tarifa: a consulta respondida tem custo `unknown`, com
 * valor nulo, nunca zero (o que o dono pagar é o plano contratado, que o pacote não conhece).
 */
function semTarifa(registros: UsageRecord[]): void {
  const respondidas = registros.filter((r) => r.kind === 'call' && r.status === 'ok');
  expect(respondidas.length).toBeGreaterThan(0);
  for (const r of respondidas) {
    expect(r.costStatus).toBe('unknown');
    expect(r.costMicroUsd).toBeNull();
  }
}

describe('Seu Rastreio medido', () => {
  it('sucesso: uma unidade, plataforma e SKU combinados, tags fixas', async () => {
    const { correios, razao, medidor } = criar();
    const cliente = new SeuRastreioClient({
      token: TOKEN,
      baseUrl: 'https://sr.test',
      medidor,
      fetch: json(200, { status: 'x', eventoMaisRecente: { data: null, local: null, destino: null, descricao: 'Objeto entregue ao destinatário' } }),
    });
    await expect(cliente.consultar(CODIGO)).resolves.toMatchObject({ classificacao: 'ENTREGUE' });
    await correios.fechar();

    expect(razao.registros).toHaveLength(1);
    expect(razao.registros[0]).toMatchObject({
      product: 'correios',
      fn: FN_RASTREIO,
      feature: 'rastreio',
      platform: 'seu-rastreio',
      model: 'seu-rastreio.query',
      sku: 'seu-rastreio.query',
      unit: 'requests',
      quantity: 1,
      status: 'ok',
      userHash: 'system',
      tenantHash: null,
    });
    semTarifa(razao.registros);
    semDadoPessoal(razao.registros);
  });

  it('404 (código desconhecido) é consulta respondida: conta uma unidade, status ok', async () => {
    const { correios, razao, medidor } = criar();
    const cliente = new SeuRastreioClient({ token: TOKEN, baseUrl: 'https://sr.test', medidor, fetch: json(404) });
    await expect(cliente.consultar(CODIGO)).resolves.toBeNull();
    await correios.fechar();
    expect(razao.registros).toHaveLength(1);
    expect(razao.registros[0]).toMatchObject({ quantity: 1, status: 'ok' });
  });

  it('falha 5xx, 401 e tempo esgotado: o RastreioError original volta e cada consulta vira um registro de erro', async () => {
    const { correios, razao, medidor } = criar({ SEU_RASTREIO_TOKEN: TOKEN });
    const base = { token: TOKEN, baseUrl: 'https://sr.test', medidor };
    await expect(new SeuRastreioClient({ ...base, fetch: json(502) }).consultar(CODIGO)).rejects.toMatchObject({ status: 502, tentavel: true });
    await expect(new SeuRastreioClient({ ...base, fetch: json(401) }).consultar(CODIGO)).rejects.toMatchObject({ code: 'nao_autorizado' });
    const estourou = (async () => {
      throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    }) as unknown as typeof fetch;
    const erro = await new SeuRastreioClient({ ...base, fetch: estourou }).consultar(CODIGO).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(RastreioError);
    await correios.fechar();

    const consultas = razao.registros.filter((r) => r.kind === 'call');
    expect(consultas).toHaveLength(3);
    expect(consultas.every((r) => r.platform === 'seu-rastreio' && r.sku === 'seu-rastreio.query')).toBe(true);
    // Estouro de tempo: o pedido pode ter sido cobrado, então o custo é desconhecido (nunca zero).
    expect(consultas.map((r) => r.status)).toEqual(['error', 'error', 'timeout']);
    expect(consultas.map((r) => r.costStatus)).toEqual(['priced', 'priced', 'unknown']);
    expect(consultas.map((r) => r.errorClass)).toEqual(['capacity', 'account', 'timeout']);
    // 401 é problema da conta: o pacote registra também o evento (sem texto), com a conta pelo hash da credencial.
    expect(razao.registros.filter((r) => r.kind === 'event')).toHaveLength(1);
    expect(consultas[1]?.accountRef).toMatch(/^[0-9a-f]{12}$/);
    semDadoPessoal(razao.registros);
  });

  it('falha de rede (sem resposta) é erro de capacidade e o erro original volta', async () => {
    const { correios, razao, medidor } = criar();
    const caiu = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const erro = await new SeuRastreioClient({ token: TOKEN, baseUrl: 'https://sr.test', medidor, fetch: caiu }).consultar(CODIGO).catch((e: unknown) => e);
    expect(erro).toMatchObject({ code: 'falha_rede', status: 0, tentavel: true });
    await correios.fechar();
    expect(razao.registros[0]).toMatchObject({ status: 'error', errorClass: 'capacity', errorCode: 'connection' });
  });

  it('sem credencial não há consulta HTTP: nada é medido', async () => {
    const { correios, razao, medidor } = criar();
    const sem = new SeuRastreioClient({ token: '', baseUrl: 'https://sr.test', medidor, fetch: json(200, {}) });
    delete process.env.SEU_RASTREIO_TOKEN;
    await expect(sem.consultar(CODIGO)).rejects.toMatchObject({ code: 'sem_credencial' });
    await correios.fechar();
    expect(razao.registros).toHaveLength(0);
  });
});

describe('PacoteVicio medido', () => {
  it('sucesso e falha usam o SKU próprio', async () => {
    const { correios, razao, medidor } = criar();
    const base = { token: TOKEN, baseUrl: 'https://pv.test', medidor };
    const ok = new PacoteVicioClient({
      ...base,
      fetch: json(200, { tracking_code: CODIGO, status: 'delivered', events: [{ timestamp: '2026-10-02T16:47:15Z', description: 'Objeto entregue ao destinatário' }] }),
    });
    await expect(ok.consultar(CODIGO)).resolves.toMatchObject({ classificacao: 'ENTREGUE' });
    await expect(new PacoteVicioClient({ ...base, fetch: json(429) }).consultar(CODIGO)).rejects.toMatchObject({ code: 'rate_limited' });
    await correios.fechar();

    // Falha: o pacote não grava unidade em chamada sem resposta (`tokens`, quantidade 0): o que vale é `status`.
    expect(razao.registros.filter((r) => r.kind === 'call').map((r) => [r.platform, r.sku, r.unit, r.quantity, r.status, r.fn])).toEqual([
      ['pacotevicio', 'pacotevicio.query', 'requests', 1, 'ok', FN_RASTREIO],
      ['pacotevicio', 'pacotevicio.query', 'tokens', 0, 'error', FN_RASTREIO],
    ]);
    semTarifa(razao.registros);
    semDadoPessoal(razao.registros);
  });
});

describe('CWS dos Correios medido', () => {
  const cws = (fetchFn: typeof fetch, medidor = criar().medidor) =>
    new CwsClient({ baseUrl: 'https://cws.test', username: 'u', accessCode: 'c', contract: '1', fetch: fetchFn, medidor });

  /** Primeiro pedido = token; os seguintes seguem o `corpos`. */
  function sequencia(...respostas: Array<[number, unknown?]>): typeof fetch {
    const fila = [...respostas];
    return (async () => {
      const [status, corpo] = fila.shift() ?? [500];
      return new Response(corpo === undefined ? '' : JSON.stringify(corpo), { status });
    }) as unknown as typeof fetch;
  }
  const TOKEN_CWS: [number, unknown] = [200, { token: 't', expiraEm: new Date(Date.now() + 3_600_000).toISOString() }];

  it('rastrear e buscarCep: uma unidade por consulta; o token (autenticação) não é consulta', async () => {
    const { correios, razao, medidor } = criar();
    const cliente = cws(sequencia(TOKEN_CWS, [200, { objetos: [] }], [200, { cep: CEP }]), medidor);
    await cliente.rastrear(CODIGO);
    await cliente.buscarCep(CEP);
    await correios.fechar();

    expect(razao.registros.map((r) => [r.platform, r.sku, r.fn, r.feature, r.quantity, r.status])).toEqual([
      ['cws-correios', 'cws-correios.query', FN_RASTREIO, 'rastreio', 1, 'ok'],
      ['cws-correios', 'cws-correios.query', FN_CEP, 'cep', 1, 'ok'],
    ]);
    semTarifa(razao.registros);
    semDadoPessoal(razao.registros);
  });

  it('falha HTTP do CWS vira registro de erro e o AppError original volta; falha do token não é medida', async () => {
    const { correios, razao, medidor } = criar({ CORREIOS_CWS_ACCESS_CODE: 'c' });
    await expect(cws(sequencia(TOKEN_CWS, [503, { msg: 'indisponível' }]), medidor).rastrear(CODIGO)).rejects.toMatchObject({ statusCode: 503 });
    await expect(cws(sequencia([401, { msg: 'credencial' }]), medidor).buscarCep(CEP)).rejects.toMatchObject({ statusCode: 401 });
    await correios.fechar();

    expect(razao.registros).toHaveLength(1);
    expect(razao.registros[0]).toMatchObject({ platform: 'cws-correios', status: 'error', errorClass: 'capacity', quantity: 0 });
    semDadoPessoal(razao.registros);
  });
});

describe('o medidor nunca derruba a consulta por falha própria', () => {
  it('instância indisponível: a consulta roda sem medir', async () => {
    const medidor = criarMedidor(async () => {
      throw new Error('razão fora do ar');
    });
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const cliente = new SeuRastreioClient({ token: TOKEN, baseUrl: 'https://sr.test', medidor, fetch: json(404) });
    await expect(cliente.consultar(CODIGO)).resolves.toBeNull();
  });

  it('semMedir só executa', async () => {
    await expect(semMedir({ ...CONSULTAS_MEDIDAS.cwsCorreios, fn: 'x', feature: 'y' }, async () => 7)).resolves.toBe(7);
  });
});
