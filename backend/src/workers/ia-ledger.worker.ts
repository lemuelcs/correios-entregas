/**
 * Entrega do razão do `@tevunia/ia` (tabela `ia_ledger`) ao Tevunia · Custos.
 * Job a cada minuto (BullMQ, agenda por `upsertJobScheduler`). Sem `CUSTOS_URL` e
 * `CUSTOS_INGEST_TOKEN` não há agenda: os registros ficam no razão até a central existir.
 */
import { Queue, Worker } from 'bullmq';
import { redisConnection } from '../queue';
import { iaDoProcesso } from '../shared/ia/instancia';

export const FILA_IA_LEDGER = 'ia-ledger';
export const AGENDA_IA_LEDGER = { every: 60_000 };

let fila: Queue | null = null;
let worker: Worker | null = null;

export function startIaLedgerWorker(): Worker | null {
  if (worker) return worker;
  const drenador = iaDoProcesso().drenador();
  if (!drenador) {
    console.log('[ia-ledger] Central não configurada (CUSTOS_URL/CUSTOS_INGEST_TOKEN): entrega desligada');
    return null;
  }

  fila = new Queue(FILA_IA_LEDGER, { connection: redisConnection });
  fila
    .upsertJobScheduler('ia-ledger-drenar', AGENDA_IA_LEDGER, { name: 'drenar' })
    .catch((err: Error) => console.error('[ia-ledger] Falha ao agendar:', err.message));

  worker = new Worker(
    FILA_IA_LEDGER,
    async () => {
      await drenador.tick();
    },
    { connection: redisConnection, concurrency: 1 },
  );
  worker.on('failed', (job, err) => console.error(`[ia-ledger] Job ${job?.id} falhou:`, err.message));
  worker.on('error', (err) => console.error('[ia-ledger] Erro do worker:', err.message));
  console.log('[ia-ledger] Worker ouvindo a fila "ia-ledger" (a cada 60 s)');
  return worker;
}

export async function stopIaLedgerWorker(): Promise<void> {
  const w = worker;
  const f = fila;
  worker = null;
  fila = null;
  await Promise.all([w?.close(), f?.close()]);
}
