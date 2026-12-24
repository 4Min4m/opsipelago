import { extraPrograms } from '../docker/programs';
import { dvc } from '../dvc';
import { vllmProgram } from '../llm/vllm';
import { mlflow } from '../ml/mlflow';
import { python } from '../ml/python';
import { modelServerProgram } from '../ml/serve';
import { trackingProvider } from '../ml/server';
import { wireMlflowWeb } from '../ml/web';
import { registerHttpProvider } from '../net';
import { registerPack } from '../registry';
import './docker';
import './git';

registerPack('ml', [python, mlflow, dvc]);
registerHttpProvider(trackingProvider, 5);
extraPrograms.mlflow = modelServerProgram;
extraPrograms.vllm = vllmProgram;
wireMlflowWeb();
