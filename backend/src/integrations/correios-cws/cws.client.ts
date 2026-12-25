import { AppError } from '../../shared/middleware/error-handler.middleware';
import { CONSULTAS_MEDIDAS, FN_CEP, FN_RASTREIO, medirConsulta, type MedidorDeConsulta } from '../../shared/ia/medidor';
import { CwsTokenResponse, RastreioResponse, CepResponse } from './cws.types';

const CWS_BASE_URL = process.env.CORREIOS_CWS_URL || 'https://api.correios.com.br';
const CWS_USERNAME = process.env.CORREIOS_CWS_USERNAME || '';
const CWS_ACCESS_CODE = process.env.CORREIOS_CWS_ACCESS_CODE || '';
const CWS_CONTRACT = process.env.CORREIOS_CWS_CONTRACT || '';
const CWS_CARTAO_POSTAGEM = process.env.CORREIOS_CWS_CARTAO_POSTAGEM || '';

// Token lifetime buffer: renew 5 minutes before actual expiry
const TOKEN_RENEWAL_BUFFER_MS = 5 * 60 * 1000;

export interface OpcoesCwsClient {
  baseUrl?: string;
  username?: string;
  accessCode?: string;
  contract?: string;
  cartaoPostagem?: string;
  fetch?: typeof fetch;
  /** Medidor de uso (`@tevunia/ia`); padrão: o do processo. */
  medidor?: MedidorDeConsulta;
}

export class CwsClient {
  private baseUrl: string;
  private username: string;
  private accessCode: string;
  private contract: string;
  private cartaoPostagem: string;
  private fetchFn: typeof fetch;
  private medidor: MedidorDeConsulta | undefined;
  private token: string | null = null;
  private tokenExpiresAt: Date | null = null;

  constructor(opcoes: OpcoesCwsClient = {}) {
    this.baseUrl = opcoes.baseUrl ?? CWS_BASE_URL;
    this.username = opcoes.username ?? CWS_USERNAME;
    this.accessCode = opcoes.accessCode ?? CWS_ACCESS_CODE;
    this.contract = opcoes.contract ?? CWS_CONTRACT;
    this.cartaoPostagem = opcoes.cartaoPostagem ?? CWS_CARTAO_POSTAGEM;
    this.fetchFn = opcoes.fetch ?? ((...args) => fetch(...args));
    this.medidor = opcoes.medidor;
  }

  /**
   * UMA consulta HTTP (rastro ou CEP) medida pelo `@tevunia/ia`: sucesso ou falha, uma unidade. O token (`authenticate`)
   * não é consulta e fica de fora; a falha dele sai antes de qualquer consulta.
   */
  private medir<R>(fn: string, feature: string, executar: () => Promise<R>): Promise<R> {
    return (this.medidor ?? medirConsulta)({ ...CONSULTAS_MEDIDAS.cwsCorreios, fn, feature }, executar);
  }

  private assertCredentials(): void {
    if (!this.username || !this.accessCode || !this.contract) {
      throw new AppError(503, 'CWS credentials not configured');
    }
  }

  /**
   * Authenticate with Correios CWS API.
   * POST /token/v1/autentica/contrato
   */
  async authenticate(): Promise<void> {
    this.assertCredentials();

    const url = `${this.baseUrl}/token/v1/autentica/contrato`;

    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from(`${this.username}:${this.accessCode}`).toString('base64')}`,
      },
      body: JSON.stringify({
        numero: this.contract,
        ...(this.cartaoPostagem ? { cartaoPostagem: this.cartaoPostagem } : {}),
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new AppError(
        response.status,
        `CWS authentication failed: ${response.statusText}`,
        body,
      );
    }

    const data = (await response.json()) as CwsTokenResponse;
    this.token = data.token;
    this.tokenExpiresAt = new Date(data.expiraEm);

    console.log(
      `[cws] Authenticated successfully. Token expires at ${this.tokenExpiresAt.toISOString()}`,
    );
  }

  /**
   * Ensure we have a valid (non-expired) token, renewing if necessary.
   */
  private async ensureAuth(): Promise<string> {
    this.assertCredentials();

    const now = new Date();
    const isExpired =
      !this.token ||
      !this.tokenExpiresAt ||
      now.getTime() >= this.tokenExpiresAt.getTime() - TOKEN_RENEWAL_BUFFER_MS;

    if (isExpired) {
      await this.authenticate();
    }

    return this.token!;
  }

  /**
   * Track an object by its tracking code.
   * GET /rastro/v1/objetos/{code}
   */
  async rastrear(codigoObjeto: string): Promise<RastreioResponse> {
    const token = await this.ensureAuth();

    const url = `${this.baseUrl}/rastro/v1/objetos/${encodeURIComponent(codigoObjeto)}`;

    return this.medir(FN_RASTREIO, 'rastreio', async () => {
      const response = await this.fetchFn(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      });

      if (!response.ok) {
        const body = await response.text();
        throw new AppError(
          response.status,
          `CWS rastrear failed for ${codigoObjeto}: ${response.statusText}`,
          body,
        );
      }

      return (await response.json()) as RastreioResponse;
    });
  }

  /**
   * Lookup an address by CEP.
   * GET /cep/v2/enderecos?cep={cep}
   */
  async buscarCep(cep: string): Promise<CepResponse> {
    const token = await this.ensureAuth();

    const cleanCep = cep.replace(/\D/g, '');
    const url = `${this.baseUrl}/cep/v2/enderecos?cep=${encodeURIComponent(cleanCep)}`;

    return this.medir(FN_CEP, 'cep', async () => {
      const response = await this.fetchFn(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      });

      if (!response.ok) {
        const body = await response.text();
        throw new AppError(
          response.status,
          `CWS buscarCep failed for ${cep}: ${response.statusText}`,
          body,
        );
      }

      return (await response.json()) as CepResponse;
    });
  }
}

export const cwsClient = new CwsClient();
