/**
 * Os padrões de boot do catálogo do `@tevunia/ia` no Correios-entregas.
 *
 * Hoje há uma única chamada de IA: a leitura dos campos do rótulo (foto do
 * destinatário), que era `GeminiLabelExtractor` direto no AI SDK. Ela vira o
 * alias `captura.rotulo.extracao`, no Gemini (`ai-studio`). Os demais aliases
 * seguem o `*`, que é obrigatório.
 *
 * As consultas de rastreio (Seu Rastreio, PacoteVicio, CWS) não são de modelo: passam por `ia.meter()` (ver
 * `medidor.ts`) e não entram no catálogo; as plataformas só constam aqui por serem chamadas pelo produto.
 *
 * Os SDKs da Anthropic, da OpenAI e do Google Generative AI declarados antes
 * no `package.json` não tinham nenhum `import`; saíram com esta adoção.
 */
import type { CatalogEntry, Platform } from '@tevunia/ia';

export const PRODUTO_DA_IA = 'correios';

export const FUNCAO_ROTULO = 'captura.rotulo.extracao';

/** Prazo da função: o mesmo teto de 15 s que a leitura do rótulo já tinha. */
export const PRAZO_ROTULO_MS = 15_000;

/** As plataformas que o Correios-entregas sabe chamar no `execute`. */
export const PLATAFORMAS_DO_CORREIOS: Platform[] = ['ai-studio', 'seu-rastreio', 'pacotevicio', 'cws-correios'];

function entrada(fn: string, modelo: string): CatalogEntry {
  return {
    fn,
    primary: { platform: 'ai-studio', model: modelo },
    chain: [],
    settings: { timeBudgetMs: PRAZO_ROTULO_MS },
    approvedPairs: [],
  };
}

/** Padrões de boot: `*` (obrigatório) e a função do rótulo, no mesmo modelo. */
export function padroesDeBoot(modelo: string): Record<string, CatalogEntry> {
  return {
    '*': entrada('*', modelo),
    [FUNCAO_ROTULO]: entrada(FUNCAO_ROTULO, modelo),
  };
}
