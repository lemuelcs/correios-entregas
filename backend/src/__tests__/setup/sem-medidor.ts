/**
 * setupFiles: nas suítes, a consulta HTTP paga não abre a instância do `@tevunia/ia` (que falaria com banco e
 * arquivos de reserva). Os testes do medidor criam o seu com `criarMedidor` e a prova fica nos testes dele.
 */
import { definirMedidor, semMedir } from '../../shared/ia/medidor';

definirMedidor(semMedir);
