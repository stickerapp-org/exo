#!/usr/bin/env python3
"""Place a model with a given layout on specific nodes (by LAN IP), without unloading others.

Usage: place.py <model_id> <Pipeline|Tensor> <ip>[,<ip>...] [base_url]
Waits until all its runners are ready.
"""

import json
import sys
import time
import urllib.request

M, SH, IPS = sys.argv[1], sys.argv[2], sys.argv[3].split(",")
B = sys.argv[4] if len(sys.argv) > 4 else "http://192.168.135.208:52415"


def get(p):
    return json.load(urllib.request.urlopen(B + p, timeout=30))


st = get("/state")
ip_of = {}
for nid, net in st.get("nodeNetwork", {}).items():
    for i in net.get("interfaces", []):
        a = str(i.get("ipAddress", ""))
        if i.get("name") == "en0" and a.count(".") == 3:
            ip_of[nid] = a
want = sorted(n for n, ip in ip_of.items() if ip in IPS)
if len(want) != len(IPS):
    sys.exit(f"nodes not found for {IPS}: {ip_of}")
meta = "MlxJacclInstance" if len(want) > 1 else "MlxRingInstance"
pick = None
for p in get(f"/instance/previews?model_id={M}")["previews"]:
    inst = p.get("instance")
    if (
        inst
        and p["sharding"] == SH
        and meta in inst
        and sorted(inst[meta]["shardAssignments"]["nodeToRunner"]) == want
    ):
        pick = inst
        break
if not pick:
    sys.exit("no matching preview (memory? weights?)")
iid = list(pick.values())[0]["instanceId"]
req = urllib.request.Request(
    B + "/instance",
    data=json.dumps({"instance": pick}).encode(),
    headers={"content-type": "application/json"},
    method="POST",
)
urllib.request.urlopen(req, timeout=60).read()
t0 = time.time()
while time.time() - t0 < 600:
    time.sleep(3)
    st = get("/state")
    inst = st.get("instances", {}).get(iid)
    if not inst:
        continue
    runners = list(list(inst.values())[0]["shardAssignments"]["runnerToShard"])
    states = [list(st["runners"].get(r, {"?": 0}))[0] for r in runners]
    if all(s == "RunnerReady" for s in states):
        print(f"{M} {SH} on {IPS}: ready in {time.time() - t0:.0f}s")
        sys.exit(0)
    if any("Failed" in s for s in states):
        sys.exit(f"failed: {states}")
sys.exit("timeout")
