import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseInstances,
  parseModels,
  parseNodes,
  placementOptions,
  splitQuant,
} from "../src/lib/panel/panel.ts";

const card = (id: string, gb: number, tensor = true) => ({
  modelId: id,
  storageSize: { inBytes: gb * 1024 ** 3 },
  supportsTensor: tensor,
});

const state = {
  topology: { nodes: ["n2", "n1"] },
  nodeIdentities: {
    n1: { friendlyName: "Mac Studio", chipId: "Apple M5 Ultra", osVersion: "27.3" },
    n2: { friendlyName: "Mac Studio (2)", chipId: "Apple M5 Ultra", osVersion: "27.3" },
  },
  nodeNetwork: {
    n1: { interfaces: [{ name: "en0", ipAddress: "10.0.0.5", interfaceType: "ethernet" }] },
    n2: { interfaces: [{ name: "en0", ipAddress: "10.0.0.20", interfaceType: "ethernet" }] },
  },
  nodeMemory: {
    n1: { ramTotal: { inBytes: 256 * 1024 ** 3 }, ramAvailable: { inBytes: 200 * 1024 ** 3 } },
    n2: { ramTotal: { inBytes: 256 * 1024 ** 3 }, ramAvailable: { inBytes: 240 * 1024 ** 3 } },
  },
  nodeDisk: {},
  nodeSystem: { n1: { gpuUsage: 0.42, temp: 51.3, sysPower: 88.6 } },
  nodeRdmaCtl: { n1: { enabled: true }, n2: { enabled: true } },
  lastSeen: { n1: "2026-12-22T10:00:00Z" },
  instances: {
    i1: {
      MlxJacclInstance: {
        shardAssignments: {
          modelId: "mlx-community/Qwen3.8-27B-8bit",
          runnerToShard: {
            r1: { TensorShardMetadata: { modelCard: card("mlx-community/Qwen3.8-27B-8bit", 28) } },
            r2: { TensorShardMetadata: { modelCard: card("mlx-community/Qwen3.8-27B-8bit", 28) } },
          },
          nodeToRunner: { n1: "r1", n2: "r2" },
        },
      },
    },
  },
  runners: { r1: { RunnerReady: {} }, r2: { RunnerLoading: {} } },
  downloads: {
    n1: [
      { DownloadCompleted: { shardMetadata: { PipelineShardMetadata: { modelCard: card("a/Big-4bit", 400) } } } },
      { DownloadPending: { shardMetadata: { PipelineShardMetadata: { modelCard: card("a/Other-4bit", 1) } } } },
    ],
  },
  customModelCards: { "x/Qwen4-35B-A3B-6bit": card("x/Qwen4-35B-A3B-6bit", 43) },
};

test("splits the quantization off a model name", () => {
  assert.deepEqual(splitQuant("Qwen3.8-27B-8bit"), ["Qwen3.8-27B", "8bit"]);
  assert.deepEqual(splitQuant("Qwen4-35B-A3B-oQ4e-mtp"), ["Qwen4-35B-A3B", "oQ4e-mtp"]);
  assert.deepEqual(splitQuant("Llama"), ["Llama", ""]);
});

test("an instance is loading until every runner is ready", () => {
  const [i] = parseInstances(state);
  assert.equal(i.split, "tensor");
  assert.equal(i.rdma, true);
  assert.deepEqual(i.nodes, ["n1", "n2"]);
  assert.equal(i.status, "loading");
  assert.equal(i.perNodeBytes, 14 * 1024 ** 3);
  assert.deepEqual(i.consumers, ["Pentest-profilen (Hermes)"]);
});

test("nodes are sorted by name and carry GPU numbers only when measured", () => {
  const nodes = parseNodes(state, parseInstances(state), Date.parse("2026-12-22T10:00:05Z"));
  assert.deepEqual(
    nodes.map((n) => n.ip),
    ["10.0.0.5", "10.0.0.20"],
  );
  assert.equal(nodes[0].gpu, 42);
  assert.equal(nodes[0].tempC, 51);
  assert.equal(nodes[0].lastSeenSec, 5);
  assert.equal(nodes[1].gpu, null);
  assert.equal(nodes[0].ramUsed, 56 * 1024 ** 3);
  assert.deepEqual(nodes[1].models, ["Qwen3.8-27B-8bit"]);
});

test("models = completed downloads + custom cards, pending downloads ignored", () => {
  const models = parseModels(state, [], parseInstances(state));
  assert.deepEqual(
    models.map((m) => m.id).sort(),
    ["a/Big-4bit", "x/Qwen4-35B-A3B-6bit"],
  );
  const q4 = models.find((m) => m.id.startsWith("x/"))!;
  assert.equal(q4.custom, true);
  assert.equal(q4.supportsSplit, true);
  assert.equal(q4.sizeBytes, 43 * 1024 ** 3);
});

test("placement: recommends the split over nodes that already hold the weights", () => {
  const inst = (kind: string, nodes: string[]) => ({
    [kind]: { shardAssignments: { nodeToRunner: Object.fromEntries(nodes.map((n) => [n, "r" + n])) } },
  });
  const previews = [
    { sharding: "Pipeline", instance: inst("MlxRingInstance", ["n1"]), memory_delta_by_node: { n1: 10 } },
    { sharding: "Pipeline", instance: inst("MlxRingInstance", ["n1"]), memory_delta_by_node: { n1: 10 } },
    { sharding: "Tensor", instance: inst("MlxRingInstance", ["n1", "n2"]) },
    { sharding: "Tensor", instance: inst("MlxJacclInstance", ["n1", "n2"]), memory_delta_by_node: { n1: 5, n2: 5 } },
    { sharding: "Tensor", instance: inst("MlxJacclInstance", ["n1", "n3"]) },
    { sharding: "Tensor", instance: null, error: "nope" },
  ];
  const opts = placementOptions(previews, { onNodes: ["n1", "n2"], supportsSplit: true }, { n1: "A", n2: "B" });
  assert.equal(opts.length, 3); // 1 node, n1+n2, n1+n3 (ring duplicate and errors dropped)
  assert.equal(opts[0].recommended, true);
  assert.deepEqual(opts[0].nodes, ["n1", "n2"]);
  assert.match(opts[0].label, /Delad över 2 noder/);
  assert.deepEqual(opts.find((o) => o.nodes.includes("n3"))!.needsDownload, ["n3"]);
});
