<script lang="ts">
  // stickerapp: cluster panel. Live view of the Studios, what runs where, and one-click
  // load/unload. Reads exo's own API (same origin), so it needs no backend of its own.
  import { onDestroy, onMount } from "svelte";
  import {
    fmtGB,
    parseInstances,
    parseModels,
    parseNodes,
    placementOptions,
    splitQuant,
    type PanelInstance,
    type PanelModel,
    type PlacementOption,
  } from "$lib/panel/panel";

  const BUILD = import.meta.env.VITE_BUILD_SHA ?? "dev";

  let cluster = $state<Record<string, unknown> | null>(null);
  let catalog = $state<Record<string, unknown>[]>([]);
  let error = $state<string | null>(null);
  let lastOk = $state(0);

  const instances = $derived(cluster ? parseInstances(cluster) : []);
  const nodes = $derived(cluster ? parseNodes(cluster, instances) : []);
  const models = $derived(cluster ? parseModels(cluster, catalog, instances) : []);
  const nodeNames = $derived(Object.fromEntries(nodes.map((n) => [n.id, n.name])));
  const ramUsed = $derived(nodes.reduce((s, n) => s + n.ramUsed, 0));
  const ramTotal = $derived(nodes.reduce((s, n) => s + n.ramTotal, 0));
  const rdmaAll = $derived(nodes.length > 0 && nodes.every((n) => n.rdma));
  // Machine clients (Hermes, scripts) call a Studio directly; the browser URL is behind SSO.
  let selfId = $state("");
  const apiBase = $derived.by(() => {
    const ip = nodes.find((n) => n.id === selfId)?.ip;
    return ip ? `http://${ip}:52415/v1` : `${location.origin}/v1`;
  });

  async function fetchState() {
    try {
      const r = await fetch("/state");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      cluster = await r.json();
      error = null;
      lastOk = Date.now();
    } catch (e) {
      error = `Når inte klustret (${(e as Error).message})`;
    }
  }
  async function fetchCatalog() {
    try {
      const r = await fetch("/v1/models");
      if (r.ok) catalog = (await r.json()).data ?? [];
    } catch {
      /* keep the last catalog */
    }
  }

  let timer: ReturnType<typeof setInterval>;
  let catTimer: ReturnType<typeof setInterval>;
  onMount(() => {
    fetchState();
    fetchCatalog();
    fetch("/node_id").then((r) => r.json()).then((id) => (selfId = String(id))).catch(() => {});
    timer = setInterval(fetchState, 2000);
    catTimer = setInterval(fetchCatalog, 30000);
  });
  onDestroy(() => {
    clearInterval(timer);
    clearInterval(catTimer);
  });

  // ---- unload (confirm in the row, no browser confirm) ----
  let confirmUnload = $state<string | null>(null);
  let busy = $state<Record<string, string>>({});
  async function unload(i: PanelInstance) {
    busy[i.id] = "Laddar ur…";
    confirmUnload = null;
    try {
      const r = await fetch(`/instance/${i.id}`, { method: "DELETE" });
      if (!r.ok) throw new Error(await r.text());
      flash(`${i.name} laddas ur`);
    } catch (e) {
      flash(`Kunde inte ladda ur ${i.name}: ${(e as Error).message}`, true);
    } finally {
      delete busy[i.id];
      fetchState();
    }
  }

  // ---- load dialog ----
  let loading = $state<PanelModel | null>(null);
  let options = $state<PlacementOption[]>([]);
  let picked = $state<string>("");
  let optionsError = $state<string | null>(null);
  let dialog: HTMLDialogElement | undefined = $state();

  async function openLoad(m: PanelModel) {
    loading = m;
    options = [];
    optionsError = null;
    picked = "";
    dialog?.showModal();
    try {
      const r = await fetch(`/instance/previews?model_id=${encodeURIComponent(m.id)}`);
      const body = await r.json();
      options = placementOptions(body.previews ?? [], m, nodeNames);
      picked = options.find((o) => o.recommended)?.key ?? options[0]?.key ?? "";
      if (!options.length) optionsError = "Modellen får inte plats någonstans just nu. Ladda ur något först.";
    } catch (e) {
      optionsError = `Kunde inte räkna fram placeringar: ${(e as Error).message}`;
    }
  }
  async function startLoad() {
    const opt = options.find((o) => o.key === picked);
    if (!opt || !loading) return;
    const name = loading.name;
    dialog?.close();
    try {
      const r = await fetch("/instance", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instance: opt.instance }),
      });
      if (!r.ok) throw new Error(await r.text());
      flash(`${name} startar på ${opt.nodes.map((n) => nodeNames[n]).join(" + ")}`);
    } catch (e) {
      flash(`Kunde inte starta ${name}: ${(e as Error).message}`, true);
    }
    loading = null;
    fetchState();
  }

  // ---- add model ----
  let newRepo = $state("");
  let adding = $state(false);
  async function addModel(e: Event) {
    e.preventDefault();
    const id = newRepo.trim().replace(/^https?:\/\/huggingface\.co\//, "");
    if (!/^[\w.-]+\/[\w.-]+$/.test(id)) {
      flash("Skriv repot som organisation/namn, t.ex. mlx-community/Qwen4-35B-A3B-6bit", true);
      return;
    }
    adding = true;
    try {
      const r = await fetch("/models/add", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model_id: id }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.detail ?? body.error?.message ?? `HTTP ${r.status}`);
      flash(`${id} tillagd${body.supports_tensor ? " (kan delas över noder)" : ""}. Ladda den nedan.`);
      newRepo = "";
      await fetchCatalog();
      fetchState();
    } catch (err) {
      flash(`Kunde inte lägga till ${id}: ${(err as Error).message}`, true);
    } finally {
      adding = false;
    }
  }

  // ---- toast ----
  let toast = $state<{ text: string; bad: boolean } | null>(null);
  let toastTimer: ReturnType<typeof setTimeout>;
  function flash(text: string, bad = false) {
    toast = { text, bad };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), 6000);
  }

  let copied = $state(false);
  async function copyApi() {
    await navigator.clipboard.writeText(apiBase);
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }

  const statusLabel = { ready: "Redo", loading: "Startar", failed: "Fel", other: "Okänt" } as const;
  const pct = (a: number, b: number) => (b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0);
  const stale = $derived(lastOk > 0 && Date.now() - lastOk > 10000);
</script>

<svelte:head><title>AI-kluster · StickerApp</title></svelte:head>

<div class="sa">
  <header class="top">
    <div class="brand">
      <span class="word">StickerApp</span><span class="sep">/</span><span class="title">AI-kluster</span>
    </div>
    {#if cluster}
      <span class="pill {nodes.length && rdmaAll ? 'ok' : 'warn'}">
        <span class="dot"></span>{nodes.length} {nodes.length === 1 ? "nod" : "noder"}{rdmaAll ? " · RDMA" : ""}
      </span>
    {/if}
    <div class="spacer"></div>
    <span class="meta mono" title="Version av vår exo-build">build {BUILD}</span>
    <a class="link" href="#/">exo-vyn →</a>
  </header>

  {#if error || stale}
    <div class="banner bad">{error ?? "Ingen uppdatering på över 10 s. Visar senaste kända läge."}</div>
  {/if}

  {#if !cluster && !error}
    <p class="empty">Hämtar läget från klustret…</p>
  {:else if cluster}
    <section class="facts">
      <div class="fact">
        <span class="lbl">Minne i bruk</span>
        <span class="val">{fmtGB(ramUsed)} <span class="muted">av {fmtGB(ramTotal)}</span></span>
        <span class="bar"><span style="width:{pct(ramUsed, ramTotal)}%"></span></span>
      </div>
      <div class="fact">
        <span class="lbl">Modeller igång</span>
        <span class="val">{instances.filter((i) => i.status === "ready").length}
          <span class="muted">av {instances.length}</span></span>
      </div>
      <div class="fact api">
        <span class="lbl">API för Hermes och skript (OpenAI/Anthropic-kompatibelt, valfri nyckel, kontorsnät/VPN)</span>
        <span class="val mono small">{apiBase}
          <button class="ghost" onclick={copyApi}>{copied ? "Kopierad ✓" : "Kopiera"}</button></span>
      </div>
    </section>

    <h2>Datorer</h2>
    <section class="nodes">
      {#each nodes as n (n.id)}
        <article class="card node">
          <div class="nodehead">
            <div>
              <div class="name">{n.name}</div>
              <div class="mono muted small">{n.ip || "–"} · {n.chip.replace("Apple ", "")}</div>
            </div>
            <span class="pill {n.rdma ? 'ok' : 'warn'} small"><span class="dot"></span>{n.rdma ? "RDMA" : "Ingen RDMA"}</span>
          </div>
          <div class="row">
            <span class="lbl">Minne</span>
            <span class="num">{fmtGB(n.ramUsed)} / {fmtGB(n.ramTotal)}</span>
          </div>
          <span class="bar"><span style="width:{pct(n.ramUsed, n.ramTotal)}%"></span></span>
          <div class="row">
            <span class="lbl">GPU</span>
            <span class="num">{n.gpu === null ? "–" : `${n.gpu} %`}{n.tempC !== null ? ` · ${n.tempC} °C` : ""}{n.watts !== null ? ` · ${n.watts} W` : ""}</span>
          </div>
          <div class="row">
            <span class="lbl">Ledigt på disk</span><span class="num">{fmtGB(n.diskFree)}</span>
          </div>
          <div class="chips">
            {#each n.models as m}<span class="chip">{m}</span>{:else}<span class="muted small">Ingen modell laddad</span>{/each}
          </div>
        </article>
      {/each}
    </section>

    <h2>Igång nu</h2>
    <section class="card tablecard">
      {#if instances.length === 0}
        <p class="empty">Ingen modell är laddad. Välj en i modellbiblioteket nedan.</p>
      {:else}
        <table>
          <thead>
            <tr><th>Modell</th><th>Körs på</th><th class="r">Minne/nod</th><th>Används av</th><th>Status</th><th></th></tr>
          </thead>
          <tbody>
            {#each instances as i (i.id)}
              <tr>
                <td>
                  <div class="name">{splitQuant(i.name)[0]}</div>
                  <div class="muted small">{i.quant || "–"}</div>
                </td>
                <td>
                  <div>{i.nodes.length === 1 ? "1 nod" : `${i.split === "tensor" ? "Delad" : "Uppdelad"} över ${i.nodes.length} noder`}{i.rdma && i.nodes.length > 1 ? " · RDMA" : ""}</div>
                  <div class="muted small">{i.nodes.map((n) => nodeNames[n] ?? n.slice(0, 6)).sort().join(" + ")}</div>
                </td>
                <td class="r num">{fmtGB(i.perNodeBytes, 1)}</td>
                <td>{#each i.consumers as c}<span class="chip">{c}</span>{:else}<span class="muted">–</span>{/each}</td>
                <td><span class="pill small {i.status === 'ready' ? 'ok' : i.status === 'failed' ? 'bad' : 'warn'}" title={i.statusText}><span class="dot"></span>{statusLabel[i.status]}</span></td>
                <td class="r act">
                  {#if busy[i.id]}
                    <span class="muted small">{busy[i.id]}</span>
                  {:else if confirmUnload === i.id}
                    <span class="confirm">
                      Ladda ur?{#if i.consumers.length} <span class="warnText">{i.consumers.join(", ")} slutar fungera.</span>{/if}
                      <button class="danger solid" onclick={() => unload(i)}>Ja, ladda ur</button>
                      <button class="ghost" onclick={() => (confirmUnload = null)}>Avbryt</button>
                    </span>
                  {:else}
                    <button class="danger" onclick={() => (confirmUnload = i.id)}>Ladda ur</button>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </section>

    <div class="h2row">
      <h2>Modellbibliotek</h2>
      <form class="add" onsubmit={addModel}>
        <input
          bind:value={newRepo}
          placeholder="Hugging Face-repo, t.ex. mlx-community/Qwen4-35B-A3B-6bit"
          aria-label="Hugging Face-repo att lägga till"
        />
        <button class="primary" disabled={adding || !newRepo.trim()}>{adding ? "Lägger till…" : "Lägg till modell"}</button>
      </form>
    </div>
    <section class="card tablecard">
      {#if models.length === 0}
        <p class="empty">Inga nedladdade modeller ännu. Lägg till en med fältet ovan.</p>
      {:else}
        <table>
          <thead>
            <tr><th>Modell</th><th class="r">Storlek</th><th>Kan delas</th><th>Finns på</th><th></th></tr>
          </thead>
          <tbody>
            {#each models as m (m.id)}
              <tr class:loaded={m.loaded}>
                <td>
                  <div class="name">{splitQuant(m.name)[0]}</div>
                  <div class="muted small mono">{m.id}</div>
                </td>
                <td class="r num">{m.sizeBytes ? fmtGB(m.sizeBytes) : "–"}</td>
                <td>{m.supportsSplit ? "Ja" : "Nej"}</td>
                <td class="small">{m.onNodes.length ? m.onNodes.map((n) => nodeNames[n] ?? n.slice(0, 6)).sort().join(", ") : "Inte nedladdad"}</td>
                <td class="r act">
                  {#if m.loaded}
                    <span class="pill ok small"><span class="dot"></span>Igång</span>
                  {:else}
                    <button class="secondary" onclick={() => openLoad(m)}>Ladda…</button>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </section>
  {/if}

  <dialog bind:this={dialog} onclose={() => (loading = null)}>
    {#if loading}
      <h3>Ladda {splitQuant(loading.name)[0]}</h3>
      <p class="muted small">{loading.id} · {fmtGB(loading.sizeBytes)}</p>
      {#if optionsError}
        <p class="banner bad">{optionsError}</p>
      {:else if !options.length}
        <p class="muted">Räknar fram var den får plats…</p>
      {:else}
        <div class="opts" role="radiogroup" aria-label="Placering">
          {#each options as o (o.key)}
            <label class="opt" class:sel={picked === o.key}>
              <input type="radio" name="placement" value={o.key} bind:group={picked} />
              <span class="optbody">
                <span class="name">{o.label}{#if o.recommended}<span class="tag">Rekommenderas</span>{/if}</span>
                <span class="muted small">{o.detail}</span>
                <span class="muted small num">
                  {Object.entries(o.perNode).map(([n, b]) => `${nodeNames[n] ?? n.slice(0, 6)}: ${fmtGB(b, 1)}`).join(" · ")}
                </span>
                {#if o.needsDownload.length}
                  <span class="warnText small">Laddas först ner till {o.needsDownload.map((n) => nodeNames[n] ?? n).join(", ")} ({fmtGB(loading.sizeBytes)} över kontorets lina)</span>
                {/if}
              </span>
            </label>
          {/each}
        </div>
      {/if}
      <div class="dlgactions">
        <button class="ghost" onclick={() => dialog?.close()}>Avbryt</button>
        <button class="primary" disabled={!picked} onclick={startLoad}>Starta modellen</button>
      </div>
    {/if}
  </dialog>

  {#if toast}
    <div class="toast" class:bad={toast.bad} role="status"><span class="dot"></span>{toast.text}</div>
  {/if}
</div>

<style>
  .sa {
    --ink: #111;
    --muted: #6b6b6b;
    --line: #e7e5e1;
    --bg: #f5f4f1;
    --card: #fff;
    --ok: #1a7f37;
    --warn: #b26a00;
    --bad: #c62828;
    position: fixed;
    inset: 0;
    overflow: auto;
    background: var(--bg);
    color: var(--ink);
    font: 14px/1.45 Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    padding: 0 0 48px;
  }
  .mono { font-family: ui-monospace, "SF Mono", Menlo, monospace; }
  .num { font-variant-numeric: tabular-nums; }
  .muted { color: var(--muted); }
  .small { font-size: 12.5px; }
  .r { text-align: right; }

  .top {
    display: flex; align-items: center; gap: 14px;
    height: 52px; padding: 0 24px;
    background: #111; color: #fff;
    position: sticky; top: 0; z-index: 5;
  }
  .brand { display: flex; align-items: baseline; gap: 8px; font-weight: 700; }
  .brand .word { letter-spacing: -0.01em; }
  .brand .sep { opacity: 0.4; }
  .brand .title { font-weight: 600; }
  .top .spacer { flex: 1; }
  .top .meta { opacity: 0.6; font-size: 12px; }
  .top .link { color: #fff; opacity: 0.8; text-decoration: none; font-size: 13px; }
  .top .link:hover { opacity: 1; }
  .top .pill { background: rgba(255, 255, 255, 0.12); color: #fff; }

  h2 { font-size: 15px; font-weight: 700; margin: 26px 24px 10px; }
  .h2row { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin: 26px 24px 10px; }
  .h2row h2 { margin: 0; }

  .banner { margin: 12px 24px 0; padding: 10px 14px; border-radius: 12px; background: #fff4e5; color: #6b3d00; }
  .banner.bad { background: #fdecea; color: #8a1c1c; }
  .empty { padding: 28px; text-align: center; color: var(--muted); margin: 0 auto; }

  .facts { display: grid; grid-template-columns: 1fr 1fr 2fr; gap: 12px; margin: 16px 24px 0; }
  .fact, .card { background: var(--card); border: 1px solid var(--line); border-radius: 16px; }
  .fact { padding: 12px 16px; display: flex; flex-direction: column; gap: 6px; }
  .lbl { color: var(--muted); font-size: 12.5px; }
  .val { font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .val.small { font-size: 13.5px; font-weight: 600; }

  .bar { display: block; height: 6px; border-radius: 999px; background: #ecebe7; overflow: hidden; }
  .bar > span { display: block; height: 100%; background: var(--ink); border-radius: 999px; transition: width 0.4s; }

  .nodes { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin: 0 24px; align-items: stretch; }
  .node { padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
  .nodehead { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; margin-bottom: 4px; }
  .name { font-weight: 600; }
  .row { display: flex; justify-content: space-between; gap: 8px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: auto; padding-top: 6px; }
  .chip { display: inline-flex; align-items: center; height: 24px; padding: 0 10px; border-radius: 999px; background: #f0efeb; font-size: 12.5px; white-space: nowrap; margin: 1px 4px 1px 0; }

  .pill { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border-radius: 999px; font-size: 12.5px; font-weight: 600; white-space: nowrap; background: #f0efeb; }
  .pill.small { height: 22px; font-size: 12px; }
  .dot { width: 7px; height: 7px; border-radius: 999px; background: currentColor; flex: none; }
  .pill.ok { color: var(--ok); }
  .pill.ok .dot { background: var(--ok); }
  .pill.warn { color: var(--warn); }
  .pill.bad { color: var(--bad); }
  .top .pill.ok { color: #7ee2a0; }
  .top .pill.ok .dot { background: #7ee2a0; }

  .tablecard { margin: 0 24px; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-size: 12px; font-weight: 600; color: var(--muted); padding: 10px 16px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  td { padding: 10px 16px; border-bottom: 1px solid var(--line); vertical-align: middle; }
  tr:last-child td { border-bottom: 0; }
  tr.loaded td { background: #fbfbf9; }
  td.act { white-space: nowrap; }
  th.r, td.r { text-align: right; }

  button { font: inherit; cursor: pointer; border-radius: 999px; height: 32px; padding: 0 14px; font-weight: 600; font-size: 13px; }
  button:disabled { cursor: default; background: #e3e2de !important; color: #9a9a9a !important; border-color: #e3e2de !important; }
  .primary { background: var(--ink); color: #fff; border: 1px solid var(--ink); }
  .secondary { background: #fff; color: var(--ink); border: 1px solid #cfcdc8; }
  .secondary:hover { border-color: var(--ink); }
  .ghost { background: transparent; border: 0; color: var(--ink); padding: 0 8px; text-decoration: underline; text-underline-offset: 3px; height: auto; }
  .danger { background: #fff; color: var(--bad); border: 1px solid var(--bad); height: 28px; padding: 0 12px; font-size: 12.5px; }
  .danger:hover, .danger.solid { background: var(--bad); color: #fff; }
  .confirm { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; }
  .warnText { color: var(--warn); }

  .add { display: flex; gap: 8px; flex: 1; max-width: 640px; }
  .add input { flex: 1; height: 36px; border: 1px solid #cfcdc8; border-radius: 12px; padding: 0 12px; font: inherit; background: #fff; color: var(--ink); }
  .add input:focus { outline: none; border-color: var(--ink); }
  .add button { height: 36px; }

  dialog { margin: auto; position: fixed; inset: 0; height: fit-content; max-height: 90vh; overflow: auto; border: 0; border-radius: 18px; padding: 22px 24px; width: min(560px, 92vw); color: var(--ink); background: #fff; font: 14px/1.45 Inter, ui-sans-serif, system-ui, sans-serif; }
  dialog::backdrop { background: rgba(17, 17, 17, 0.35); }
  dialog h3 { margin: 0 0 2px; font-size: 17px; }
  .opts { display: flex; flex-direction: column; gap: 8px; margin: 16px 0; }
  .opt { display: flex; gap: 10px; align-items: flex-start; padding: 12px 14px; border: 1px solid var(--line); border-radius: 14px; cursor: pointer; }
  .opt.sel { border-color: var(--ink); box-shadow: inset 0 0 0 1px var(--ink); }
  .opt input { margin-top: 3px; accent-color: #111; }
  .optbody { display: flex; flex-direction: column; gap: 2px; }
  .tag { margin-left: 8px; font-size: 11.5px; font-weight: 600; color: var(--ok); background: #e8f5ec; border-radius: 999px; padding: 1px 8px; }
  .dlgactions { display: flex; justify-content: flex-end; gap: 8px; align-items: center; }

  .toast { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); background: #111; color: #fff; padding: 10px 16px; border-radius: 999px; display: flex; gap: 8px; align-items: center; font-size: 13.5px; max-width: 90vw; z-index: 10; }
  .toast .dot { background: #7ee2a0; }
  .toast.bad .dot { background: #ff8a80; }

  @media (max-width: 900px) {
    .facts { grid-template-columns: 1fr 1fr; }
    .fact.api { grid-column: 1 / -1; }
    .h2row { flex-direction: column; align-items: stretch; }
  }
</style>
