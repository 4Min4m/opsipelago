/** MLflow-style tracking data, plain JSON inside SimState. */

export interface Experiment {
  id: string;
  name: string;
  artifactLocation: string;
  lifecycle: 'active' | 'deleted';
  created: number;
}

export interface Run {
  id: string;
  name: string;
  experimentId: string;
  status: 'FINISHED' | 'FAILED';
  start: number;
  end: number;
  user: string;
  params: Record<string, string>;
  metrics: Record<string, number>;
  tags: Record<string, string>;
  /** Artifact path → content (model/MLmodel, model/model.pkl...). */
  artifacts: Record<string, string>;
  /** `runs/delete` moves a run to the trash (deleted); absent = active. */
  lifecycle?: 'active' | 'deleted';
}

export interface ModelVersion {
  version: number;
  runId: string;
  source: string;
  created: number;
  description?: string;
  tags?: Record<string, string>;
  /** Who registered it (the UI's "Created by"); absent = the run's user. */
  user?: string;
}

export interface RegisteredModel {
  name: string;
  created: number;
  description?: string;
  tags?: Record<string, string>;
  versions: ModelVersion[];
  /** alias → version (MLflow 2.9+ aliases such as "champion"). */
  aliases: Record<string, number>;
}

export interface TrackingStore {
  experiments: Experiment[];
  runs: Run[];
  models: RegisteredModel[];
}

export interface MlState {
  /** Tracking servers reachable over HTTP, by "host:port". */
  servers: Record<string, TrackingStore>;
  /** File stores (./mlruns), by absolute path. */
  local: Record<string, TrackingStore>;
  seq: number;
}

/** A fitted model: a linear classifier over standardized numeric features. */
export interface FittedModel {
  estimator: string;
  features: string[];
  target: string;
  mu: number[];
  sd: number[];
  w: number[];
  b: number;
  /** Mean of each feature in the training data (drift monitoring compares against it). */
  trainedOn: { rows: number; means: Record<string, number> };
}
