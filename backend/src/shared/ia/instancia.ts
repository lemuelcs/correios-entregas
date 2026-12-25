/**
 * A instância do `@tevunia/ia` no Correios-entregas (Tevunia · Custos, F4).
 *
 * Um processo usa UMA instância ({@link iaDoProcesso}): o disjuntor, a latência
 * observada e o orçamento local moram nela. Testes criam a sua com
 * {@link criarIaDoCorreios}.
 *
 * A entrega à central fica desligada enquanto `CUSTOS_URL` e `CUSTOS_INGEST_TOKEN`
 * não estiverem configuradas: sem as duas, valem os padrões de boot e o razão
 * (tabela `ia_ledger`) guarda os registros até a central existir.
 *
 * Nomes de ambiente (como nos demais produtos): `CUSTOS_URL`, `CUSTOS_INGEST_TOKEN`,
 * `CUSTOS_AMBIENTE`, `IA_HMAC_SECRET_V1`, `IA_MONITOR_TOKEN`. Os nomes antigos
 * `IA_CENTRAL_URL` e `IA_CENTRAL_TOKEN` seguem como FALLBACK, com aviso de
 * depreciação; nada quebra em DEV nem em prod.
 *
 * Nunca registra segredo, token ou chave em log.
 */
import { createHmac, randomBytes } from 'crypto';
import os from 'os';
import path from 'path';
import { Pool } from 'pg';
import {
  accountRef,
  builtinChecks,
  createDrainer,
  createHealthCheck,
  createIa,
  type Drainer,
  type Env,
  type HealthCheckHandle,
  type Ia,
  type LedgerStore,
  type Platform,
} from '@tevunia/ia';
import { PgLedgerStore } from '@tevunia/ia/pg';
import logger from '../utils/logger';
import { padroesDeBoot, PLATAFORMAS_DO_CORREIOS, PRODUTO_DA_IA } from './catalogo';

export { PRODUTO_DA_IA, PLATAFORMAS_DO_CORREIOS } from './catalogo';

export const MODELO_PADRAO_IA = 'gemini-3.1-flash-lite';

/** Só as chaves que esta parte lê. */
export type EnvIa = Partial<Record<string, string | undefined>>;

export interface OpcoesDaIa {
  /** Razão próprio; ausente = `PgLedgerStore` sobre `DATABASE_URL`. */
  ledger?: LedgerStore;
  fetch?: typeof fetch;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

/** O logger do pacote (`warn(evento, dados)`) sobre o pino (`warn(dados, evento)`). */
export const loggerDoPacote = {
  info: (evento: string, dados?: object) => logger.info({ ...dados }, `ia.${evento}`),
  warn: (evento: string, dados?: object) => logger.warn({ ...dados }, `ia.${evento}`),
  error: (evento: string, dados?: object) => logger.error({ ...dados }, `ia.${evento}`),
};

export interface CorreiosIa {
  ia: Ia;
  ledger: LedgerStore;
  ambiente: Env;
  /** `true` quando a entrega à central está configurada. */
  centralConfigurada: boolean;
  /** Relatório de `/saude/ia` (o token de monitoramento vem da rota). */
  saude: HealthCheckHandle;
  /** Drenador do razão para a central (um por processo). */
  drenador(): Drainer | null;
  /** Para a consulta do catálogo e termina as gravações pendentes. */
  fechar(): Promise<void>;
}

/** Os segredos do HMAC por versão. A versão 0 é derivada do `JWT_SECRET` (sem ele, um segredo descartável do processo). */
function segredosDeHmac(env: EnvIa): { version: number; secrets: Record<number, string> } {
  const secrets: Record<number, string> = {
    0: env.JWT_SECRET
      ? createHmac('sha256', env.JWT_SECRET).update('correios:ia-hmac:v0').digest('hex')
      : randomBytes(32).toString('hex'),
  };
  let version = 0;
  if (env.IA_HMAC_SECRET_V1) {
    secrets[1] = env.IA_HMAC_SECRET_V1;
    version = 1;
  }
  return { version, secrets };
}

export function ambienteDaIa(env: EnvIa): Env {
  const valor = (env.CUSTOS_AMBIENTE ?? '').trim().toLowerCase();
  if (valor === 'prod' || valor === 'dev' || valor === 'local' || valor === 'verify' || valor === 'batch') return valor;
  return env.NODE_ENV === 'production' ? 'prod' : 'dev';
}

/** URL e token da central, com o fallback aos nomes antigos (avisando uma vez). */
export function centralDaIa(env: EnvIa): { centralUrl?: string; token?: string } {
  const url = env.CUSTOS_URL || env.IA_CENTRAL_URL || undefined;
  const token = env.CUSTOS_INGEST_TOKEN || env.IA_CENTRAL_TOKEN || undefined;
  if (!env.CUSTOS_INGEST_TOKEN && env.IA_CENTRAL_TOKEN) {
    logger.warn('IA_CENTRAL_TOKEN está depreciado: use CUSTOS_INGEST_TOKEN (o nome antigo segue como fallback)');
  }
  if (!env.CUSTOS_URL && env.IA_CENTRAL_URL) {
    logger.warn('IA_CENTRAL_URL está depreciado: use CUSTOS_URL (o nome antigo segue como fallback)');
  }
  return url && token ? { centralUrl: url, token } : {};
}

/** `accountRef` da credencial configurada (nunca o segredo). */
function contas(env: EnvIa): Partial<Record<Platform, string>> {
  const refs: Partial<Record<Platform, string>> = {};
  if (env.CAPTURA_AI_API_KEY) refs['ai-studio'] = accountRef(env.CAPTURA_AI_API_KEY);
  if (env.SEU_RASTREIO_TOKEN) refs['seu-rastreio'] = accountRef(env.SEU_RASTREIO_TOKEN);
  if (env.PACOTEVICIO_API_KEY) refs.pacotevicio = accountRef(env.PACOTEVICIO_API_KEY);
  if (env.CORREIOS_CWS_ACCESS_CODE) refs['cws-correios'] = accountRef(env.CORREIOS_CWS_ACCESS_CODE);
  return refs;
}

export function criarIaDoCorreios(env: EnvIa = process.env, opcoes: OpcoesDaIa = {}): CorreiosIa {
  const ambiente = ambienteDaIa(env);
  const hmac = segredosDeHmac(env);
  const modelo = env.CAPTURA_AI_MODEL?.trim() || MODELO_PADRAO_IA;
  const estado = env.IA_STATE_DIR ?? path.join(os.tmpdir(), 'correios-ia');
  const central = centralDaIa(env);
  const ledger: LedgerStore = opcoes.ledger ?? new PgLedgerStore(new Pool({ connectionString: env.DATABASE_URL }));
  const fallbackDir = path.join(estado, 'reserva');

  const ia = createIa({
    product: PRODUTO_DA_IA,
    env: ambiente,
    ...central,
    defaults: padroesDeBoot(modelo),
    ledger,
    cacheDir: path.join(estado, 'catalogo'),
    fallbackDir,
    hmac,
    supportedPlatforms: PLATAFORMAS_DO_CORREIOS,
    accounts: contas(env),
    logger: loggerDoPacote,
    ...(opcoes.fetch ? { fetch: opcoes.fetch } : {}),
    ...(opcoes.now ? { now: opcoes.now } : {}),
    ...(opcoes.sleep ? { sleep: opcoes.sleep } : {}),
  });

  const saude = createHealthCheck(builtinChecks({ 'ai-studio': env.CAPTURA_AI_API_KEY || undefined }));
  let drenador: Drainer | null = null;

  return {
    ia,
    ledger,
    ambiente,
    centralConfigurada: Boolean(central.centralUrl && central.token),
    saude,
    drenador() {
      if (!central.centralUrl || !central.token) return null;
      drenador ??= createDrainer({
        product: PRODUTO_DA_IA,
        env: ambiente,
        store: ledger,
        centralUrl: central.centralUrl,
        token: central.token,
        fallbackDir,
        hmacVersion: hmac.version,
        logger: loggerDoPacote,
        ...(opcoes.fetch ? { fetch: opcoes.fetch } : {}),
        ...(opcoes.now ? { now: opcoes.now } : {}),
      });
      return drenador;
    },
    async fechar() {
      await ia.close();
    },
  };
}

let doProcesso: CorreiosIa | undefined;

/** A instância do processo (criada na primeira chamada, com o ambiente do processo). */
export function iaDoProcesso(): CorreiosIa {
  doProcesso ??= criarIaDoCorreios(process.env);
  return doProcesso;
}

/** Troca (ou descarta) a instância do processo. Para testes. */
export function definirIaDoProcesso(instancia: CorreiosIa | undefined): void {
  doProcesso = instancia;
}
