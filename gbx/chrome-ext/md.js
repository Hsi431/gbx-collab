// Minimal, dependency-free Markdown -> DOM renderer for agy / Gemini replies.
// Never uses innerHTML: every piece of text goes through textContent / text nodes,
// so a reply cannot inject markup or script into the side panel.
// Supports: headings, paragraphs, fenced code, inline code, bold, italic, links,
// bare URLs, (nested) bullet / ordered lists, blockquotes, hr, GFM tables.
(() => {
  const RE_FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
  const RE_HEAD = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const RE_HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const RE_QUOTE = /^\s{0,3}>\s?/;
  const RE_LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const RE_TSEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const INLINE_SRC =
    "(`+)([^`]|[^`][\\s\\S]*?[^`])\\1(?!`)" + // 1,2 code
    "|\\*\\*(?=\\S)([\\s\\S]*?\\S)\\*\\*" + // 3 bold
    "|__(?=\\S)([\\s\\S]*?\\S)__" + // 4 bold
    "|\\*(?=[^\\s*])([^*\\n]*?[^\\s*])\\*" + // 5 em
    "|\\[([^\\]\\n]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)" + // 6,7 link
    "|(https?:\\/\\/[^\\s<>()\\u3000-\\u303f\\uff00-\\uffef]*[^\\s<>().,;:!?'\"\\u3000-\\u303f\\uff00-\\uffef])"; // 8 url

  const h = (tag, cls) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    return n;
  };
  const indentOf = (l) => l.match(/^\s*/)[0].replace(/\t/g, "    ").length;

  function link(parent, label, href) {
    const a = h("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = label;
    parent.append(a);
  }

  function inline(parent, text) {
    const re = new RegExp(INLINE_SRC, "g");
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.append(text.slice(last, m.index));
      if (m[1]) {
        const c = h("code");
        c.textContent = m[2];
        parent.append(c);
      } else if (m[3] != null || m[4] != null) {
        const s = h("strong");
        inline(s, m[3] != null ? m[3] : m[4]);
        parent.append(s);
      } else if (m[5] != null) {
        const e = h("em");
        inline(e, m[5]);
        parent.append(e);
      } else if (m[6] != null) {
        link(parent, m[6], m[7]);
      } else if (m[8]) {
        link(parent, m[8], m[8]);
      }
      last = re.lastIndex;
    }
    if (last < text.length) parent.append(text.slice(last));
  }

  function startsBlock(lines, i) {
    const l = lines[i];
    return (
      RE_FENCE.test(l) || RE_HEAD.test(l) || RE_HR.test(l) || RE_QUOTE.test(l) || RE_LIST.test(l) ||
      (l.includes("|") && i + 1 < lines.length && RE_TSEP.test(lines[i + 1]))
    );
  }

  function cells(row) {
    let s = row.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    return s.split("|").map((c) => c.trim());
  }

  function table(rows) {
    const wrap = h("div", "md-table");
    const t = h("table");
    const thead = h("thead");
    const hr = h("tr");
    for (const c of cells(rows[0])) {
      const th = h("th");
      inline(th, c);
      hr.append(th);
    }
    thead.append(hr);
    const tbody = h("tbody");
    for (const r of rows.slice(1)) {
      const tr = h("tr");
      for (const c of cells(r)) {
        const td = h("td");
        inline(td, c);
        tr.append(td);
      }
      tbody.append(tr);
    }
    t.append(thead, tbody);
    wrap.append(t);
    return wrap;
  }

  function list(buf, base) {
    const first = buf[0].match(RE_LIST);
    const ordered = /\d/.test(first[2]);
    const el = h(ordered ? "ol" : "ul");
    if (ordered) {
      const n = parseInt(first[2], 10);
      if (n !== 1) el.setAttribute("start", String(n));
    }
    let cur = null;
    const flush = () => {
      if (!cur) return;
      const li = h("li");
      let head = cur[0];
      let rest = cur.slice(1);
      // lazy continuation lines belong to the item's own text
      while (rest.length && rest[0].trim() && !RE_LIST.test(rest[0]) && !RE_FENCE.test(rest[0])) {
        head += "\n" + rest[0].trim();
        rest = rest.slice(1);
      }
      inline(li, head);
      if (rest.some((r) => r.trim())) {
        renderBlocks(rest.map((r) => r.slice(Math.min(indentOf(r), base + 2))), li);
      }
      el.append(li);
      cur = null;
    };
    for (const l of buf) {
      const m = l.match(RE_LIST);
      if (m && indentOf(l) === base) {
        flush();
        cur = [m[3]];
      } else if (cur) {
        cur.push(l);
      }
    }
    flush();
    return el;
  }

  function renderBlocks(lines, parent) {
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      let m;
      if ((m = line.match(RE_FENCE))) {
        const fence = m[1];
        const buf = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence)) {
          buf.push(lines[i]);
          i++;
        }
        i++;
        const pre = h("pre");
        const code = h("code");
        code.textContent = buf.join("\n");
        if (m[2]) pre.setAttribute("data-lang", m[2]);
        pre.append(code);
        parent.append(pre);
        continue;
      }
      if ((m = line.match(RE_HEAD))) {
        // #/## -> h3/h4, ### and deeper -> h5 (side panel is narrow; keep the scale small)
        const hd = h("h" + Math.min(5, m[1].length + 2));
        inline(hd, m[2]);
        parent.append(hd);
        i++;
        continue;
      }
      if (RE_HR.test(line)) {
        parent.append(h("hr"));
        i++;
        continue;
      }
      if (RE_QUOTE.test(line)) {
        const buf = [];
        while (i < lines.length && lines[i].trim() && RE_QUOTE.test(lines[i])) {
          buf.push(lines[i].replace(RE_QUOTE, ""));
          i++;
        }
        const bq = h("blockquote");
        renderBlocks(buf, bq);
        parent.append(bq);
        continue;
      }
      if (line.includes("|") && i + 1 < lines.length && RE_TSEP.test(lines[i + 1])) {
        const rows = [line];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
          rows.push(lines[i]);
          i++;
        }
        parent.append(table(rows));
        continue;
      }
      if (RE_LIST.test(line)) {
        const base = indentOf(line);
        const ordered = /\d/.test(line.match(RE_LIST)[2]);
        const buf = [line];
        i++;
        while (i < lines.length) {
          const l = lines[i];
          if (!l.trim()) {
            let j = i + 1;
            while (j < lines.length && !lines[j].trim()) j++;
            if (j < lines.length && (indentOf(lines[j]) > base || (RE_LIST.test(lines[j]) && indentOf(lines[j]) >= base))) {
              buf.push("");
              i++;
              continue;
            }
            break;
          }
          if (indentOf(l) === base && RE_LIST.test(l) && /\d/.test(l.match(RE_LIST)[2]) !== ordered) break;
          if (indentOf(l) > base || (RE_LIST.test(l) && indentOf(l) === base)) {
            buf.push(l);
            i++;
            continue;
          }
          if (!startsBlock(lines, i)) {
            buf.push(" ".repeat(base + 2) + l.trim());
            i++;
            continue;
          }
          break;
        }
        parent.append(list(buf, base));
        continue;
      }
      const buf = [line.trim()];
      i++;
      while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) {
        buf.push(lines[i].trim());
        i++;
      }
      const p = h("p");
      inline(p, buf.join("\n"));
      parent.append(p);
    }
  }

  function render(text) {
    const frag = document.createDocumentFragment();
    renderBlocks(String(text || "").replace(/\r\n?/g, "\n").split("\n"), frag);
    return frag;
  }

  window.GbxMarkdown = { render };
})();
