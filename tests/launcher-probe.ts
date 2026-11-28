// Shared by the launcher hover audit: measures controls in the page.
// Marks the visible controls under `roots` with data-hv and measures each one:
// its composited fill (own and ancestors up to the popup/launcher root, over
// the wallpaper colour) and the worst contrast of its text or icon.
export const measure = (args: { roots: string; backdrop: string; only?: number; controls?: string }) => {
  const cv = document.createElement("canvas"); cv.width = cv.height = 1;
  const cx = cv.getContext("2d", { willReadFrequently: true })!;
  const rgba = (c: string): number[] => {
    cx.clearRect(0, 0, 1, 1); cx.fillStyle = "#000"; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1);
    const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255];
  };
  const over = (top: number[], under: number[]) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = (c: number[]) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const contrast = (a: number[], b: number[]) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const roots = [...document.querySelectorAll<HTMLElement>(args.roots)];
  const background = (el: HTMLElement, root: HTMLElement) => {
    const chain: HTMLElement[] = [];
    for (let n: HTMLElement | null = el; n; n = n.parentElement) { chain.push(n); if (n === root) break; }
    let bg = rgba(args.backdrop);
    for (const n of chain.reverse()) bg = over(rgba(getComputedStyle(n).backgroundColor), bg);
    return bg;
  };
  const opacityOf = (el: HTMLElement) => { let o = 1; for (let n: HTMLElement | null = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o; };
  if (args.only === undefined) {
    document.querySelectorAll("[data-hv]").forEach((n) => n.removeAttribute("data-hv"));
    let i = 0;
    for (const root of roots) for (const el of root.querySelectorAll<HTMLElement>(args.controls ?? "button, [role=option], [role=menuitem], summary, a[href]")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight || getComputedStyle(el).visibility === "hidden") continue;
      el.setAttribute("data-hv", String(i++));
    }
  }
  const out: Record<string, unknown>[] = [];
  for (const el of document.querySelectorAll<HTMLElement>("[data-hv]")) {
    const index = Number(el.dataset.hv);
    if (args.only !== undefined && index !== args.only) continue;
    const root = roots.find((r) => r.contains(el))!;
    const bg = background(el, root);
    const opacity = opacityOf(el);
    // Provider letter badges are decorative logos, not text to read.
    const texts = [el, ...el.querySelectorAll<HTMLElement>("*")].filter((n) => !n.closest(".session-provider") &&
      [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent!.trim()) && getComputedStyle(n).display !== "none");
    const disabled = el.matches(":disabled, [aria-disabled=true]");
    let ratio = 99, need = 4.5, worst = "";
    const pairs = texts.length ? texts : [el];
    for (const n of pairs) {
      const cs = getComputedStyle(n);
      const fg = rgba(cs.color); fg[3] *= opacity;
      const k = contrast(over(fg, background(n, root)), background(n, root));
      const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 600;
      const want = !texts.length || disabled || size >= 18 || (bold && size >= 14) ? 3 : 4.5;
      if (k / want < ratio / need) { ratio = k; need = want; worst = `${n.tagName.toLowerCase()} fg ${cs.color} on ${background(n, root).slice(0, 3).map(Math.round).join(",")}`; }
    }
    const text = (el.innerText || el.getAttribute("aria-label") || el.title || "").replace(/\s+/g, " ").trim().slice(0, 30);
    const key = `${el.tagName.toLowerCase()}.${[...el.classList].filter((c) => !/active|sel|open|highlight/.test(c)).join(".")}|${el.getAttribute("aria-label") || text.replace(/\d+/g, "#")}`;
    out.push({ index, key, text, bg: bg.slice(0, 3).map(Math.round).join(","), fg: pairs.map((n) => getComputedStyle(n).color).join("/"), ratio, need, worst, hidden: opacity < 0.05 });
  }
  return out;
};


// Lists every visible text under `root` whose contrast against its composited
// background (element and ancestor fills up to `root`, over the wallpaper
// colour) is below 4.5:1, or 3:1 for large or disabled text.
export const textProbe = (args: { root: string; backdrop: string }) => {
  const cv = document.createElement("canvas"); cv.width = cv.height = 1;
  const cx = cv.getContext("2d", { willReadFrequently: true })!;
  const rgba = (c: string): number[] => {
    cx.clearRect(0, 0, 1, 1); cx.fillStyle = "#000"; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1);
    const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255];
  };
  const over = (top: number[], under: number[]) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = (c: number[]) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a: number[], b: number[]) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const out: string[] = [];
  for (const root of document.querySelectorAll<HTMLElement>(args.root)) for (const el of [root, ...root.querySelectorAll<HTMLElement>("*")]) {
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent!.trim()).join(" ").trim()
      || (el.matches("input, textarea") ? ((el as HTMLInputElement).value || (el as HTMLInputElement).placeholder) : "");
    if (!text) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    const chain: HTMLElement[] = []; let opacity = 1;
    for (let n: HTMLElement | null = el; n; n = n.parentElement) { chain.push(n); opacity *= Number(getComputedStyle(n).opacity); if (n === root) break; }
    if (opacity < 0.05) continue;
    let bg = rgba(args.backdrop);
    for (const n of chain.reverse()) bg = over(rgba(getComputedStyle(n).backgroundColor), bg);
    const isPlaceholder = el.matches("input, textarea") && !(el as HTMLInputElement).value;
    const fgRaw = rgba(isPlaceholder ? getComputedStyle(el, "::placeholder").color : cs.color);
    fgRaw[3] *= opacity;
    const fg = over(fgRaw, bg);
    const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 600;
    const disabled = el.closest(":disabled") !== null;
    const need = disabled || size >= 18 || (bold && size >= 14) ? 3 : 4.5;
    const k = ratio(fg, bg);
    if (k < need) {
      const path = [el, el.parentElement].filter(Boolean).map((n) => n!.tagName.toLowerCase() + (n!.classList.length ? "." + [...n!.classList].join(".") : "")).join(" < ");
      out.push(`${k.toFixed(2)} < ${need} "${text.slice(0, 40)}" ${path}`);
    }
  }
  return [...new Set(out)];
};
