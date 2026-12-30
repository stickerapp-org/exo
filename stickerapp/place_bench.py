#!/usr/bin/env python3
"""Place a model with a given sharding on the exo cluster, wait until ready, bench, unload.

Usage: place_bench.py <model_id> <Pipeline|Tensor> <MlxRing|MlxJaccl> <n_nodes> [base_url]
Prints: load time, greedy output (for comparing 1-node vs 2-node), decode tok/s over 3 runs,
tool-call check via the skill's tooltest.py, thinking-off check.
"""

import json
import os
import subprocess
import sys
import time
import urllib.request

M, SH, META, N = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
B = sys.argv[5] if len(sys.argv) > 5 else "http://192.168.135.208:52415"


def get(path):
    return json.load(urllib.request.urlopen(B + path, timeout=30))


def post(path, body, method="POST", timeout=600):
    req = urllib.request.Request(
        B + path,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"content-type": "application/json"},
        method=method,
    )
    return json.load(urllib.request.urlopen(req, timeout=timeout))


# unload everything first so memory/placement is clean
for iid in list(get("/state").get("instances", {})):
    post(f"/instance/{iid}", None, method="DELETE")
time.sleep(3)

prev = get(f"/instance/previews?model_id={M}")["previews"]
pick = None
for p in prev:
    inst = p.get("instance")
    if not inst or p["sharding"] != SH or p["instance_meta"] != META:
        continue
    if len(list(inst.values())[0]["shardAssignments"]["nodeToRunner"]) == N:
        pick = inst
        break
if pick is None:
    sys.exit(
        f"no preview for {SH}/{META}/{N}: "
        + str([(p["sharding"], p["instance_meta"], p.get("error")) for p in prev])
    )

t0 = time.time()
post("/instance", {"instance": pick})
while True:
    time.sleep(2)
    runners = [list(v)[0] for v in get("/state").get("runners", {}).values()]
    if runners and all(r == "RunnerReady" for r in runners) and len(runners) == N:
        break
    if any("Failed" in r for r in runners) or time.time() - t0 > 600:
        sys.exit(f"load failed: {runners}")
print(f"[{SH}/{META}/{N} nodes] loaded in {time.time() - t0:.0f}s")


def chat(body):
    return post("/v1/chat/completions", body)


g = chat(
    {
        "model": M,
        "max_tokens": 60,
        "temperature": 0,
        "enable_thinking": False,
        "messages": [
            {
                "role": "user",
                "content": "List the first ten prime numbers, comma separated, nothing else.",
            }
        ],
    }
)
print("greedy:", repr(g["choices"][0]["message"]["content"][:120]))

speeds = []
for _ in range(3):
    t = time.time()
    d = chat(
        {
            "model": M,
            "max_tokens": 400,
            "temperature": 0,
            "enable_thinking": False,
            "messages": [
                {
                    "role": "user",
                    "content": "Write a 300-word story about a lighthouse keeper.",
                }
            ],
        }
    )
    el = time.time() - t
    speeds.append(d["usage"]["completion_tokens"] / el)
print("decode (end-to-end) tok/s:", [round(s, 1) for s in speeds])

off = chat(
    {
        "model": M,
        "max_tokens": 30,
        "reasoning_effort": "none",
        "messages": [{"role": "user", "content": "Say hi"}],
    }
)
print("thinking-off ok:", repr(off["choices"][0]["message"]["content"][:40]))

tt = os.path.expanduser("~/.hermes/skills/infra/local-llm-cluster/scripts/tooltest.py")
out = subprocess.run(
    [sys.executable, tt, M, "5", B], capture_output=True, text=True, timeout=900
).stdout
print("\n".join(s for s in out.splitlines() if "correct" in s or "decode" in s))
