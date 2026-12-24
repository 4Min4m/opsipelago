/**
 * Finding what the learner meant, and saying honestly when a real command is not simulated (step 198). A typo gets
 * the real tool's error; a real command the simulator does not have gets an `opsipelago:` line, never a real-looking
 * error.
 */

/** Levenshtein distance. */
export function distance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return dp[a.length][b.length];
}

/** The nearest of `names`, at most `max` edits away; the first of equals. */
export function closest(name: string, names: Iterable<string>, max = Infinity): string | null {
  let best: string | null = null;
  let score = max + 1;
  for (const n of names) {
    const d = distance(name, n);
    if (d < score) {
      score = d;
      best = n;
    }
  }
  return best;
}

/** A likely typo of one of `names`: one edit in a short word, two in a long one; words of one or two letters never. */
export const typoOf = (name: string, names: Iterable<string>): string | null => (name.length < 3 ? null : closest(name, names, name.length > 5 ? 2 : 1));

/** Real programs that are not simulated, with the nearest thing that is ('' when there is none). */
export const REAL_PROGRAMS: Record<string, string> = {
  yum: 'apt', dnf: 'apt', snap: 'apt', brew: 'apt', wget: 'curl -O URL', http: 'curl',
  htop: 'top', btop: 'top', iotop: 'vmstat, ps aux', iostat: 'vmstat', mpstat: 'vmstat', pidstat: 'ps aux, top', perf: '',
  python: 'python3', python3: '', pip: '', pip3: '', make: '', gcc: '', go: '', java: '', ruby: '', perl: 'sed, awk',
  'docker-compose': 'docker compose', podman: 'docker', nerdctl: 'docker', buildah: 'docker build', skopeo: '',
  vllm: 'docker run vllm/vllm-openai-cpu', minikube: '', kind: '', k3d: '', k9s: 'kubectl get, kubectl describe', kubectx: 'kubectl config use-context', kubens: 'kubectl config set-context --current --namespace=NAME', stern: 'kubectl logs -f',
  'nvidia-smi': 'kubectl describe node NAME (its cards), curl http://HOST:PORT/metrics (vLLM)', tcpdump: 'ss, curl -v', strace: '', ltrace: '', iftop: 'ss', nethogs: 'ss', mtr: 'traceroute', nmap: 'nc -zv HOST PORT', telnet: 'nc -zv HOST PORT',
  nft: 'iptables, ufw', 'firewall-cmd': 'ufw', ncdu: 'du -sh *', tmux: '', screen: '', watch: 'run the command again', rsync: 'cp, scp', emacs: 'nano',
  'ansible-galaxy': '', tofu: 'terraform', terragrunt: 'terraform', pulumi: 'terraform', eksctl: '', az: '', gcloud: '', mysql: 'psql', mongosh: '',
};

/** `opsipelago: 'docker scout' is a real command, but it is not simulated. Try: …` */
export const notSimulated = (what: string, instead = ''): string => `opsipelago: '${what}' is a real command, but it is not simulated${instead ? `. Try: ${instead}` : ''}\n`;
