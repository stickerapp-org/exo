// stickerapp: data layer for the cluster panel (/#/panel). Pure functions over exo's
// /state, /v1/models and /instance/previews, so the page stays thin and this is unit-tested.

export const GB = 1024 ** 3;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const bytes = (v: unknown): number => Number(obj(v).inBytes ?? 0);
/** exo wraps tagged unions as {"Tag": {...}}. */
const tagOf = (v: unknown): [string, Json] => {
  const o = obj(v);
  const k = Object.keys(o)[0] ?? "";
  return [k, obj(o[k])];
};

/** Who calls which model. Kept here so it lives in git next to the panel. */
export const MODEL_CONSUMERS: Record<string, string[]> = {
  "mlx-community/Qwen3.8-27B-8bit": ["Pentest-profilen (Hermes)"],
};

/** Our names for the Studios, by LAN IP (the macOS names "Mac Studio (2)" don't match the order). */
export const NODE_LABELS: Record<string, string> = {
  "192.168.135.208": "Studio 1",
  "192.168.135.135": "Studio 2",
  "192.168.135.136": "Studio 3",
};

export interface PanelNode {
  id: string;
  name: string;
  ip: string;
  chip: string;
  os: string;
  ramTotal: number;
  ramUsed: number;
  diskFree: number;
  rdma: boolean;
  gpu: number | null; // 0-100
  tempC: number | null;
  watts: number | null;
  lastSeenSec: number | null;
  models: string[];
}

export interface PanelInstance {
  id: string;
  modelId: string;
  name: string;
  quant: string;
  split: "tensor" | "pipeline";
  rdma: boolean;
  nodes: string[]; // node ids
  status: "ready" | "loading" | "failed" | "other";
  statusText: string;
  perNodeBytes: number;
  consumers: string[];
}

export interface PanelModel {
  id: string;
  name: string;
  quant: string;
  sizeBytes: number;
  supportsSplit: boolean;
  onNodes: string[]; // node ids where fully downloaded
  loaded: boolean;
  custom: boolean;
  capabilities: string[];
  contextLength: number;
}

export function shortName(modelId: string): string {
  return modelId.includes("/") ? modelId.slice(modelId.indexOf("/") + 1) : modelId;
}

/** "Qwen3.8-27B-8bit" -> ["Qwen3.8-27B", "8bit"]. */
export function splitQuant(name: string): [string, string] {
  const m = name.match(/^(.*?)-((?:\d+bit|bf16|fp16|fp8|mxfp4|nvfp4|oQ\w+)(?:-.*)?)$/i);
  return m ? [m[1], m[2]] : [name, ""];
}

export function nodeIp(state: Json, nodeId: string): string {
  const ifaces = (obj(obj(state.nodeNetwork)[nodeId]).interfaces as Json[] | undefined) ?? [];
  const en0 = ifaces.find((i) => i.name === "en0" && /^\d+\.\d+\.\d+\.\d+$/.test(String(i.ipAddress)));
  const any = ifaces.find(
    (i) => i.interfaceType === "ethernet" && /^\d+\.\d+\.\d+\.\d+$/.test(String(i.ipAddress)),
  );
  return String((en0 ?? any)?.ipAddress ?? "");
}

export function parseInstances(state: Json): PanelInstance[] {
  const runners = obj(state.runners);
  const out: PanelInstance[] = [];
  for (const [id, raw] of Object.entries(obj(state.instances))) {
    const [kind, inst] = tagOf(raw);
    const sa = obj(inst.shardAssignments);
    const modelId = String(sa.modelId ?? "");
    const runnerToShard = obj(sa.runnerToShard);
    const nodeToRunner = obj(sa.nodeToRunner);
    const [shardKind, shard] = tagOf(Object.values(runnerToShard)[0]);
    const card = obj(shard.modelCard);
    const nRunners = Math.max(1, Object.keys(runnerToShard).length);
    const states = Object.keys(runnerToShard).map((r) => tagOf(runners[r])[0] || "RunnerPending");
    let status: PanelInstance["status"] = "other";
    if (states.length && states.every((s) => s === "RunnerReady" || s === "RunnerRunning")) status = "ready";
    else if (states.some((s) => s.includes("Failed"))) status = "failed";
    else if (states.some((s) => /Loading|Pending|Warming|Connect|Download|Idle/.test(s))) status = "loading";
    const name = shortName(modelId);
    const [, quant] = splitQuant(name);
    out.push({
      id,
      modelId,
      name,
      quant,
      split: shardKind.startsWith("Tensor") ? "tensor" : "pipeline",
      rdma: kind.includes("Jaccl"),
      nodes: Object.keys(nodeToRunner),
      status,
      statusText: states.join(", "),
      perNodeBytes: bytes(card.storageSize) / nRunners,
      consumers: MODEL_CONSUMERS[modelId] ?? [],
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function parseNodes(state: Json, instances: PanelInstance[], now = Date.now()): PanelNode[] {
  const topo = obj(state.topology);
  const ids = (topo.nodes as string[] | undefined) ?? Object.keys(obj(state.nodeIdentities));
  const nodes = ids.map((id): PanelNode => {
    const ident = obj(obj(state.nodeIdentities)[id]);
    const mem = obj(obj(state.nodeMemory)[id]);
    const disk = obj(obj(state.nodeDisk)[id]);
    const sys = obj(obj(state.nodeSystem)[id]);
    const hasSys = Object.keys(sys).length > 0;
    const seen = obj(state.lastSeen)[id];
    const total = bytes(mem.ramTotal);
    const gpuRaw = Number(sys.gpuUsage ?? 0);
    const ip = nodeIp(state, id);
    return {
      id,
      name: NODE_LABELS[ip] ?? String(ident.friendlyName ?? id.slice(0, 8)),
      ip,
      chip: String(ident.chipId ?? ""),
      os: String(ident.osVersion ?? ""),
      ramTotal: total,
      ramUsed: Math.max(0, total - bytes(mem.ramAvailable)),
      diskFree: bytes(disk.available),
      rdma: Boolean(obj(obj(state.nodeRdmaCtl)[id]).enabled),
      gpu: hasSys ? Math.round(gpuRaw <= 1 ? gpuRaw * 100 : gpuRaw) : null,
      tempC: hasSys && Number(sys.temp) > 0 ? Math.round(Number(sys.temp)) : null,
      // macmon reports ~0 W system power on M5 Ultra: hide it rather than show "0 W".
      watts: hasSys && Number(sys.sysPower) >= 1 ? Math.round(Number(sys.sysPower)) : null,
      lastSeenSec: typeof seen === "string" ? Math.max(0, Math.round((now - Date.parse(seen)) / 1000)) : null,
      models: instances.filter((i) => i.nodes.includes(id)).map((i) => i.name),
    };
  });
  // Stable order (our labels first, then IP) so cards never jump around between polls.
  return nodes.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.ip.localeCompare(b.ip, undefined, { numeric: true }));
}

/** Models fully downloaded on at least one node, plus custom cards, merged with /v1/models. */
export function parseModels(state: Json, catalog: Json[], instances: PanelInstance[]): PanelModel[] {
  const byId = new Map<string, Json>(catalog.map((m) => [String(m.id), m]));
  const onNodes = new Map<string, Set<string>>();
  for (const [nodeId, list] of Object.entries(obj(state.downloads))) {
    for (const d of (list as unknown[]) ?? []) {
      const [tag, body] = tagOf(d);
      if (tag !== "DownloadCompleted") continue;
      const [, shard] = tagOf(body.shardMetadata);
      const id = String(obj(shard.modelCard).modelId ?? "");
      if (!id) continue;
      if (!onNodes.has(id)) onNodes.set(id, new Set());
      onNodes.get(id)!.add(nodeId);
    }
  }
  const ids = new Set<string>([...onNodes.keys(), ...Object.keys(obj(state.customModelCards))]);
  const loaded = new Set(instances.map((i) => i.modelId));
  return [...ids]
    .map((id): PanelModel => {
      const m = byId.get(id) ?? {};
      const custom = obj(obj(state.customModelCards)[id]);
      const name = shortName(id);
      return {
        id,
        name,
        quant: String(m.quantization || splitQuant(name)[1] || ""),
        sizeBytes: Number(m.storage_size_megabytes ?? 0) * 1024 * 1024 || bytes(custom.storageSize),
        supportsSplit: Boolean(m.supports_tensor ?? custom.supportsTensor),
        onNodes: [...(onNodes.get(id) ?? [])].sort(),
        loaded: loaded.has(id),
        custom: Boolean(m.is_custom ?? Object.keys(custom).length > 0),
        capabilities: (m.capabilities as string[] | undefined) ?? [],
        contextLength: Number(m.context_length ?? custom.contextLength ?? 0),
      };
    })
    .sort((a, b) => Number(b.loaded) - Number(a.loaded) || a.name.localeCompare(b.name));
}

export interface PlacementOption {
  key: string;
  label: string;
  detail: string;
  nodes: string[];
  perNode: Record<string, number>;
  instance: Json;
  recommended: boolean;
  needsDownload: string[]; // node ids without the weights
}

/** Turn /instance/previews into the few choices a person makes: how many nodes, split or not. */
export function placementOptions(
  previews: Json[],
  model: Pick<PanelModel, "onNodes" | "supportsSplit">,
  names: Record<string, string>,
): PlacementOption[] {
  const seen = new Set<string>();
  const opts: PlacementOption[] = [];
  for (const p of previews) {
    if (!p.instance || p.error) continue;
    const [kind, inst] = tagOf(p.instance);
    const nodes = Object.keys(obj(obj(inst.shardAssignments).nodeToRunner));
    const tensor = p.sharding === "Tensor";
    const rdma = kind.includes("Jaccl");
    // One node: the RDMA/ring variants are the same thing; multi-node: prefer RDMA.
    if (nodes.length > 1 && !rdma) continue;
    const key = `${nodes.length}:${tensor ? "t" : "p"}:${[...nodes].sort().join(",")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const nodeNames = nodes.map((n) => names[n] ?? n.slice(0, 6)).join(" + ");
    opts.push({
      key,
      label:
        nodes.length === 1
          ? `1 nod · ${nodeNames}`
          : `${tensor ? "Delad" : "Uppdelad i lager"} över ${nodes.length} noder · RDMA`,
      detail:
        nodes.length === 1
          ? "Hela modellen på en dator"
          : tensor
            ? `${nodeNames} räknar på varje token tillsammans (snabbare)`
            : `${nodeNames} tar var sin del av lagren (för stora modeller)`,
      nodes,
      perNode: Object.fromEntries(
        Object.entries(obj(p.memory_delta_by_node)).map(([k, v]) => [k, Number(v)]),
      ),
      instance: obj(p.instance),
      recommended: false,
      needsDownload: nodes.filter((n) => !model.onNodes.includes(n)),
    });
  }
  // Recommend: split over the most nodes that already hold the weights, else the
  // single node that has them; never one that has to download first if avoidable.
  const ranked = [...opts].sort((a, b) => {
    const dl = a.needsDownload.length - b.needsDownload.length;
    if (dl) return dl;
    const ta = a.key.includes(":t:") ? 1 : 0;
    const tb = b.key.includes(":t:") ? 1 : 0;
    if (ta !== tb) return tb - ta;
    return b.nodes.length - a.nodes.length;
  });
  if (ranked[0]) ranked[0].recommended = true;
  return ranked;
}

export function fmtGB(b: number, digits = 0): string {
  return `${(b / GB).toFixed(digits)} GB`;
}
