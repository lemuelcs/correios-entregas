/**
 * O caminho do `@tevunia/ia` no Correios-entregas, sem rede e sem banco: razão em memória e
 * `execute` falso (nada de chamada paga nas suítes).
 */
import os from 'os';
import path from 'path';
import { mkdtempSync } from 'fs';
import type { LedgerStore, UsageRecord } from '@tevunia/ia';
import { FUNCAO_ROTULO, PRODUTO_DA_IA, padroesDeBoot } from '../catalogo';
import { ambienteDaIa, centralDaIa, criarIaDoCorreios, type CorreiosIa } from '../instancia';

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

function criar(env: Record<string, string | undefined> = {}): { correios: CorreiosIa; razao: RazaoEmMemoria } {
  const razao = new RazaoEmMemoria();
  const estado = mkdtempSync(path.join(os.tmpdir(), 'correios-ia-teste-'));
  const correios = criarIaDoCorreios(
    { JWT_SECRET: 'x'.repeat(40), CAPTURA_AI_API_KEY: 'chave-de-teste', IA_STATE_DIR: estado, ...env },
    { ledger: razao },
  );
  return { correios, razao };
}

describe('catálogo do Correios-entregas', () => {
  it('tem o padrão `*` obrigatório e a função do rótulo no modelo configurado', () => {
    const padroes = padroesDeBoot('gemini-3.1-flash-lite');
    expect(padroes['*']).toBeDefined();
    expect(padroes[FUNCAO_ROTULO]?.primary).toEqual({ platform: 'ai-studio', model: 'gemini-3.1-flash-lite' });
  });

  it('resolve a função do rótulo para o Gemini do catálogo (sem central)', () => {
    const { correios } = criar({ CAPTURA_AI_MODEL: 'gemini-3.1-flash-lite' });
    expect(correios.ia.resolve(FUNCAO_ROTULO).entry.primary).toMatchObject({ platform: 'ai-studio', model: 'gemini-3.1-flash-lite' });
  });
});

describe('ambiente e central', () => {
  it('CUSTOS_AMBIENTE vale; sem ele, production = prod e o resto = dev', () => {
    expect(ambienteDaIa({ CUSTOS_AMBIENTE: 'dev' })).toBe('dev');
    expect(ambienteDaIa({ NODE_ENV: 'production' })).toBe('prod');
    expect(ambienteDaIa({ NODE_ENV: 'development' })).toBe('dev');
  });

  it('CUSTOS_URL + CUSTOS_INGEST_TOKEN configuram a entrega', () => {
    expect(centralDaIa({ CUSTOS_URL: 'https://c.example', CUSTOS_INGEST_TOKEN: 't' })).toEqual({ centralUrl: 'https://c.example', token: 't' });
  });

  it('os nomes antigos seguem como fallback; sem token, a entrega fica desligada', () => {
    expect(centralDaIa({ IA_CENTRAL_URL: 'https://c.example', IA_CENTRAL_TOKEN: 't' })).toEqual({ centralUrl: 'https://c.example', token: 't' });
    expect(centralDaIa({ CUSTOS_URL: 'https://c.example' })).toEqual({});
  });

  it('sem central configurada, não há drenador', () => {
    const { correios } = criar();
    expect(correios.centralConfigurada).toBe(false);
    expect(correios.drenador()).toBeNull();
  });
});

describe('chamada pelo ia.run', () => {
  it('grava o registro com produto correios, função, tenant e usuário (hasheados), sem texto', async () => {
    const { correios, razao } = criar();
    const resultado = await correios.ia.run(
      { fn: FUNCAO_ROTULO, tenant: 'unidade-1', user: 'usuario-1', feature: 'captura' },
      async (alvo) => ({
        result: 'ok',
        usage: { unit: 'tokens', inputTokens: 1200, outputTokens: 80 },
        servedModel: alvo.model,
      }),
    );
    expect(resultado).toBe('ok');
    await correios.fechar();

    expect(razao.registros).toHaveLength(1);
    const [registro] = razao.registros;
    expect(registro).toMatchObject({
      product: PRODUTO_DA_IA,
      fn: FUNCAO_ROTULO,
      platform: 'ai-studio',
      model: 'gemini-3.1-flash-lite',
      status: 'ok',
    });
    expect(registro.tenantHash).toBeTruthy();
    expect(registro.tenantHash).not.toBe('unidade-1');
    expect(registro.userHash).not.toBe('usuario-1');
    expect(JSON.stringify(registro)).not.toContain('unidade-1');
    expect(JSON.stringify(registro)).not.toContain('usuario-1');
  });
});
