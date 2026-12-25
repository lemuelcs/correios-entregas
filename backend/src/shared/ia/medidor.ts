/**
 * Medidor das consultas HTTP pagas que não são IA (Tevunia · Custos, Onda 2): Seu Rastreio, PacoteVicio e CWS dos
 * Correios. Passa pelo `meter()` do `@tevunia/ia`, o mesmo mecanismo do Gemini (`instancia.ts`): UMA unidade (`requests`)
 * por consulta HTTP; a falha vira registro com `status` de erro e a classe do erro, e o erro original volta intacto.
 *
 * Só contagens e rótulos fixos: nunca o código de rastreio, o CEP, o nome, o endereço nem o CPF. O usuário é `system`
 * e não há inquilino.
 *
 * Sem tarifa publicada na tabela do pacote, o custo sai `unknown` (nunca zero). Os SKUs abaixo entram na 0.5.0 do
 * `@tevunia/ia`; até lá o registro já conta as consultas.
 */
import type { Ia } from '@tevunia/ia';
import logger from '../utils/logger';

/** Plataformas e SKUs combinados com o pacote `@tevunia/ia` (Onda 2). */
export const CONSULTAS_MEDIDAS = {
  seuRastreio: { platform: 'seu-rastreio', sku: 'seu-rastreio.query' },
  pacoteVicio: { platform: 'pacotevicio', sku: 'pacotevicio.query' },
  cwsCorreios: { platform: 'cws-correios', sku: 'cws-correios.query' },
} as const;

/** O que a consulta é, sem dado pessoal: o chamador só escolhe entre rótulos fixos. */
export interface ConsultaMedida {
  platform: string;
  sku: string;
  /** Nome da função no razão da central (`entregas.rastreio.consulta`). */
  fn: string;
  /** Agrupamento no Custos (`rastreio`, `cep`). */
  feature: string;
}

export const FN_RASTREIO = 'entregas.rastreio.consulta';
export const FN_CEP = 'captura.cep.consulta';

/** Executa `executar` (UMA consulta HTTP) e a registra. Devolve o que `executar` devolve; relança o que ele lançar. */
export type MedidorDeConsulta = <R>(consulta: ConsultaMedida, executar: () => Promise<R>) => Promise<R>;

/** O mínimo do `Ia` que o medidor usa. */
export type IaMedidora = Pick<Ia, 'meter'>;

const statusHttp = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 599 ? v : undefined;

/**
 * O que o `@tevunia/ia` lê para classificar uma falha são o `status` HTTP e marcadores do erro (`name`/`code`). Os
 * erros dos clientes (`RastreioError`: status 0 e `code: 'timeout'`; `AppError`: `statusCode`) não usam esses nomes,
 * então a consulta lança este embrulho, só com os fatos, sem mensagem nem corpo, e o medidor devolve o ORIGINAL.
 */
class FalhaDaConsulta extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;

  constructor(readonly original: unknown) {
    super('falha da consulta');
    const e = (original ?? {}) as { name?: unknown; code?: unknown; status?: unknown; statusCode?: unknown };
    this.status = statusHttp(e.status) ?? statusHttp(e.statusCode);
    const estourou = e.name === 'TimeoutError' || e.name === 'AbortError' || e.code === 'timeout';
    this.name = estourou ? 'TimeoutError' : 'FalhaDaConsulta';
    // Sem resposta e sem estouro de tempo (status 0 do `RastreioError`): é a rede.
    if (this.status === undefined && !estourou && (e.status === 0 || e.code === 'falha_rede')) this.code = 'ECONNRESET';
  }
}

/** Sem medição: roda a consulta e mais nada. */
export const semMedir: MedidorDeConsulta = (_consulta, executar) => executar();

/**
 * Medidor sobre uma instância do `@tevunia/ia`. `obterIa` falhar (ex.: razão indisponível na subida) nunca derruba a
 * consulta: avisa e roda sem medir. Já o que o `meter()` lança (limite de dev, erro da própria consulta) segue adiante.
 */
export function criarMedidor(obterIa: () => Promise<IaMedidora>): MedidorDeConsulta {
  return async <R>(consulta: ConsultaMedida, executar: () => Promise<R>): Promise<R> => {
    let ia: IaMedidora;
    try {
      ia = await obterIa();
    } catch (err) {
      logger.warn({ platform: consulta.platform, erro: (err as Error)?.name }, 'ia.medidor indisponível: consulta segue sem medir');
      return executar();
    }
    try {
      return await ia.meter(
        {
          fn: consulta.fn,
          tenant: null,
          user: 'system',
          feature: consulta.feature,
          platform: consulta.platform,
          sku: consulta.sku,
        },
        async () => {
          let result: R;
          try {
            result = await executar();
          } catch (err) {
            throw new FalhaDaConsulta(err);
          }
          return { result, usage: { unit: 'requests', quantity: 1 } };
        },
      );
    } catch (err) {
      // O chamador vê o erro da consulta como ele foi; o embrulho só serviu para classificar.
      throw err instanceof FalhaDaConsulta ? err.original : err;
    }
  };
}

/** O medidor do processo: a instância do `@tevunia/ia` (ESM) só sobe na primeira consulta. */
const doProcesso: MedidorDeConsulta = criarMedidor(async () => (await import('./instancia')).iaDoProcesso().ia);

let atual: MedidorDeConsulta = doProcesso;

/** O medidor em uso; os clientes de API o chamam quando não recebem outro. */
export const medirConsulta: MedidorDeConsulta = (consulta, executar) => atual(consulta, executar);

/** Troca (ou, sem argumento, restaura) o medidor do processo. Para testes e para suítes sem banco. */
export function definirMedidor(medidor?: MedidorDeConsulta): void {
  atual = medidor ?? doProcesso;
}
