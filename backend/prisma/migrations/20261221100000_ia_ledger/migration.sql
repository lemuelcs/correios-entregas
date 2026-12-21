-- Razão do @tevunia/ia (ADR-009) para o Correios-entregas: migrações 001 a 003 do pacote, na ordem.
-- Diferença: os índices parciais (WHERE custos_sent_at IS NULL) viraram índices simples, porque o Prisma não
-- representa índice parcial no schema e o próximo `migrate dev` tentaria removê-lo. A consulta continua correta.
-- Razão de chamadas pagas para produtos sem razão próprio (@tevunia/ia, ADR-009). É também a caixa de saída:
-- `custos_sent_at` NULL = ainda não entregue ao Tevunia · Custos. Não há coluna para prompt nem resposta.
CREATE TABLE IF NOT EXISTS ia_ledger (
  id                    uuid        PRIMARY KEY,
  request_id            text        NOT NULL,
  attempt               integer     NOT NULL,
  kind                  text        NOT NULL CHECK (kind IN ('call', 'event')),
  product               text        NOT NULL,
  env                   text        NOT NULL CHECK (env IN ('prod', 'dev', 'verify', 'local', 'batch')),
  fn                    text        NOT NULL,
  feature               text,
  attributed            boolean     NOT NULL,
  tenant_hash           text,
  user_hash             text        NOT NULL,
  hmac_version          integer     NOT NULL,
  provider              text        NOT NULL,
  platform              text        NOT NULL,
  account_ref           text,
  model                 text        NOT NULL,
  sku                   text        NOT NULL,
  unit                  text        NOT NULL
                        CHECK (unit IN ('tokens', 'characters', 'seconds', 'images', 'requests', 'messages')),
  input_tokens          bigint      NOT NULL DEFAULT 0,
  output_tokens         bigint      NOT NULL DEFAULT 0,
  cache_read_tokens     bigint      NOT NULL DEFAULT 0,
  cache_write_5m_tokens bigint      NOT NULL DEFAULT 0,
  cache_write_1h_tokens bigint      NOT NULL DEFAULT 0,
  quantity              numeric(18, 4) NOT NULL DEFAULT 0,
  cost_micro_usd        bigint,
  cost_status           text        NOT NULL CHECK (cost_status IN ('priced', 'unknown', 'estimated')),
  charge_category       text        NOT NULL
                        CHECK (charge_category IN ('usage', 'fee', 'purchase', 'credit', 'adjustment')),
  price_version         text,
  status                text        NOT NULL
                        CHECK (status IN ('ok', 'error', 'timeout', 'refusal', 'budget_refused')),
  error_class           text        CHECK (error_class IN ('account', 'capacity', 'request', 'timeout', 'unknown')),
  error_code            text,
  failover_from         text,
  latency_ms            integer     NOT NULL,
  occurred_at           timestamptz NOT NULL,
  source                text        NOT NULL CHECK (source IN ('runtime', 'batch', 'cli', 'script')),
  sdk_version           text        NOT NULL,
  custos_sent_at        timestamptz,
  custos_status         text        CHECK (custos_status IN ('accepted', 'rejected'))
);

-- A busca de pendentes não varre o histórico.
CREATE INDEX IF NOT EXISTS ia_ledger_pending_idx ON ia_ledger (occurred_at, id);
CREATE INDEX IF NOT EXISTS ia_ledger_occurred_idx ON ia_ledger (occurred_at);
-- O modelo do passo de onde veio a troca (US-007 AC-3), ao lado de `failover_from` (a plataforma). Só acréscimo, sem
-- padrão: as linhas já gravadas ficam com NULL.
ALTER TABLE ia_ledger ADD COLUMN IF NOT EXISTS failover_from_model text;
-- Pedidos de apagamento de cliente ainda não confirmados pela central (@tevunia/ia, #43, ADR-009). É a segunda faixa
-- da caixa de saída do razão: `custos_sent_at` NULL = ainda não entregue. A linha é APAGADA quando a central responde
-- 200 (o código do cliente não sobrevive à confirmação); recusada com 4xx, fica marcada `rejected`.
-- `clients` guarda o código em cada versão do segredo; `unexported`, valores ainda não exportados, sem código.
CREATE TABLE IF NOT EXISTS ia_ledger_erasure (
  id             uuid        PRIMARY KEY,
  client_kind    text        NOT NULL CHECK (client_kind IN ('user', 'tenant')),
  clients        jsonb       NOT NULL,
  unexported     jsonb       NOT NULL DEFAULT '[]',
  created_at     timestamptz NOT NULL DEFAULT now(),
  custos_sent_at timestamptz,
  custos_status  text        CHECK (custos_status IN ('accepted', 'rejected'))
);

CREATE INDEX IF NOT EXISTS ia_ledger_erasure_pending_idx ON ia_ledger_erasure (created_at, id);
