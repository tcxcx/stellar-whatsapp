if (params.has('screenshot')) {
  Object.defineProperty(window, '__QA_TEXT_BOXES__', {
    get() {
      const boxes = [];
      const range = document.createRange();
      for (const el of document.querySelectorAll(
        '#public *,#tour .beat *,#vista .topline,#tour .docket :is(b,small)'
      )) {
        if (el.closest('.sr,svg,[hidden],[inert]')) continue;
        const style = getComputedStyle(el);
        if (style.visibility !== 'visible') continue;
        let opacity = 1;
        for (let parent = el; parent; parent = parent.parentElement)
          opacity *= Number(getComputedStyle(parent).opacity);
        if (opacity < 0.25) continue;
        for (const node of el.childNodes) {
          if (node.nodeType !== Node.TEXT_NODE || !node.textContent.trim()) continue;
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) {
            const control = el.closest('button,a');
            const space = control
              ? Math.min((control.offsetHeight - rect.height) / 2, parseFloat(style.fontSize) * 0.7)
              : 0;
            const x0 = Math.max(0, Math.floor(rect.left - space)),
              x1 = Math.min(innerWidth, Math.ceil(rect.right + space));
            const y0 = Math.max(0, Math.floor(rect.top - space)),
              y1 = Math.min(innerHeight, Math.ceil(rect.bottom + space));
            if (x1 - x0 < 4 || y1 - y0 < 4) continue;
            boxes.push({
              x0,
              y0,
              x1,
              y1,
              label: el.tagName + ' ' + node.textContent.trim().slice(0, 36),
              color: style.color,
              opacity,
              fontSize: parseFloat(style.fontSize),
              fontWeight: Number(style.fontWeight),
            });
          }
        }
      }
      return boxes;
    },
  });
}
