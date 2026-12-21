import { startGeocoderWorker, stopGeocoderWorker } from './geocoder.worker';
import { startPyvrpWorker, stopPyvrpWorker } from './pyvrp.worker';
import { startDneSyncWorker, stopDneSyncWorker } from './dne-sync.worker';
import { startNpsNotifyWorker, stopNpsNotifyWorker } from './nps-notify.worker';
import { startFotoRetencaoWorker, stopFotoRetencaoWorker } from './foto-retencao.worker';
import { startEntregasRastreioWorker, stopEntregasRastreioWorker } from './entregas-rastreio.worker';
import { startEntregasAvisoWorker, stopEntregasAvisoWorker } from './entregas-aviso.worker';
import { startIaLedgerWorker, stopIaLedgerWorker } from './ia-ledger.worker';

export function startWorkers(): void {
  startGeocoderWorker();
  startPyvrpWorker();
  startDneSyncWorker();
  startNpsNotifyWorker();
  startFotoRetencaoWorker();
  startEntregasRastreioWorker();
  startEntregasAvisoWorker();
  startIaLedgerWorker();
}

export async function stopWorkers(): Promise<void> {
  await Promise.all([
    stopGeocoderWorker(),
    stopPyvrpWorker(),
    stopDneSyncWorker(),
    stopNpsNotifyWorker(),
    stopFotoRetencaoWorker(),
    stopEntregasRastreioWorker(),
    stopEntregasAvisoWorker(),
    stopIaLedgerWorker(),
  ]);
}
