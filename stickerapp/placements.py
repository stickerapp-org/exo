#!/usr/bin/env python3
"""Save the cluster's running models (model, layout, node IPs) or re-place a saved list.

placements.py save <file> [base_url]     before a restart (a restart unloads every model)
placements.py restore <file> [base_url]  after it: waits for all nodes, then places each again
"""

import json
import os
import subprocess
import sys
import time
import urllib.request

cmd, path = sys.argv[1], sys.argv[2]
B = sys.argv[3] if len(sys.argv) > 3 else "http://192.168.135.208:52415"
here = os.path.dirname(os.path.abspath(__file__))


def state():
    return json.load(urllib.request.urlopen(B + "/state", timeout=30))


def ips(st):
    out = {}
    for nid, net in st.get("nodeNetwork", {}).items():
        for i in net.get("interfaces", []):
            a = str(i.get("ipAddress", ""))
            if i.get("name") == "en0" and a.count(".") == 3:
                out[nid] = a
    return out


if cmd == "save":
    st = state()
    ip_of = ips(st)
    saved = []
    for raw in st.get("instances", {}).values():
        sa = list(raw.values())[0]["shardAssignments"]
        shard = list(list(sa["runnerToShard"].values())[0])[0]
        saved.append(
            {
                "model": sa["modelId"],
                "sharding": "Tensor" if shard.startswith("Tensor") else "Pipeline",
                "ips": sorted(ip_of.get(n, n) for n in sa["nodeToRunner"]),
            }
        )
    with open(path, "w") as f:
        json.dump(saved, f, indent=1)
    print(f"saved {len(saved)} placements to {path}")
elif cmd == "restore":
    with open(path) as f:
        saved = json.load(f)
    want = {ip for s in saved for ip in s["ips"]}
    t0 = time.time()
    while time.time() - t0 < 300:
        try:
            if want <= set(ips(state()).values()):
                break
        except Exception:
            pass
        time.sleep(5)
    time.sleep(10)
    bad = 0
    for s in saved:
        r = subprocess.run(
            [
                sys.executable,
                os.path.join(here, "place.py"),
                s["model"],
                s["sharding"],
                ",".join(s["ips"]),
                B,
            ]
        )
        bad += r.returncode != 0
    sys.exit(1 if bad else 0)
