export const MANAGED_INPUT_COUNT_ATTEMPT_MS = 9_500;

const countUrl = 'https://api.openai.com/v1/responses/input_tokens';
const exitPorts = {
  primary: 10818,
  backup: 10828,
  'backup-2': 10829,
  'backup-3': 10839,
  'primary-2': 10830,
  'primary-3': 10831,
} as const;

type ExitId = keyof typeof exitPorts;
export type InputCountExitPort = (typeof exitPorts)[ExitId];

type Health = {
  active: string | null;
  nodes: ReadonlyArray<{ id: string; healthy: boolean }>;
};

export function createManagedInputCountOptions({
  defaultFetch,
  getHealth,
  fetchViaExit,
}: {
  defaultFetch: (request: Request) => Promise<Response>;
  getHealth: () => Promise<Health>;
  fetchViaExit: (request: Request, port: InputCountExitPort) => Promise<Response>;
}) {
  const readHealth = () => Promise.resolve().then(getHealth).catch(() => undefined);
  let firstHealth: ReturnType<typeof readHealth> | undefined;
  const initialHealth = () => firstHealth ??= readHealth();

  async function timeoutMs() {
    const health = await initialHealth();
    const healthy = new Set(health?.nodes
      .filter(({ id, healthy }) => healthy && Object.hasOwn(exitPorts, id))
      .map(({ id }) => id));
    // Short attempts only help when a healthy router exit has real standby capacity.
    return health?.active && healthy.has(health.active) && healthy.size >= 2
      ? MANAGED_INPUT_COUNT_ATTEMPT_MS : undefined;
  }

  async function fetchImpl(request: Request, attempt: number) {
    if (request.method !== 'POST' || request.url !== countUrl) {
      return defaultFetch(request);
    }

    if (attempt === 2) {
      const [initial, current] = await Promise.all([initialHealth(), readHealth()]);
      request.signal.throwIfAborted();
      // The router can fail over before the first tunnel is established.
      const healthyExit = (initial?.active || current?.active) && current?.nodes.find(
        ({ id, healthy }) => healthy && id !== initial?.active && id !== current.active
          && Object.hasOwn(exitPorts, id),
      );
      if (healthyExit) {
        return fetchViaExit(request, exitPorts[healthyExit.id as ExitId]);
      }
    }
    return defaultFetch(request);
  }

  return { timeoutMs, fetchImpl };
}
