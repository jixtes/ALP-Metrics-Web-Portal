import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { t } from "../i18n";

export default function DashboardTabs({ tabs, activeKey, onSelect }) {
  const row = useRef(null);
  const measurements = useRef(null);
  const trigger = useRef(null);
  const menuId = useId();
  const [limit, setLimit] = useState(0);
  const [open, setOpen] = useState(false);
  const more = <>{t("More")} <span aria-hidden="true">▾</span></>;

  // Measure every label even when its tab is in the dropdown.
  useLayoutEffect(() => {
    const container = row.current;
    const buttons = Array.from(measurements.current.children);
    const moreButton = buttons.pop();
    function fit() {
      // Use CSS pixels throughout because the dashboard applies zoom on laptops.
      const width = container.clientWidth;
      if (!width) return;
      const gap = parseFloat(getComputedStyle(container).columnGap);
      const widths = buttons.map((button) => parseFloat(getComputedStyle(button).width));
      const total = widths.reduce((sum, size) => sum + size + gap, -gap);
      if (total <= width) {
        setLimit(widths.length);
        setOpen(false);
        return;
      }
      const moreWidth = parseFloat(getComputedStyle(moreButton).width);
      let used = moreWidth;
      let count = 0;
      for (const size of widths) {
        if (used + gap + size > width) break;
        used += gap + size;
        count++;
      }
      container.style.setProperty("--more-offset", `${used - moreWidth}px`);
      setLimit(count);
    }
    fit();
    const observer = new ResizeObserver(fit);
    [container, ...buttons, moreButton].forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [tabs.length]);

  useEffect(() => {
    if (!open) return;
    function dismiss(event) {
      if (!row.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  const overflow = tabs.slice(limit);
  const selected = overflow.find((tab) => tab.key === activeKey);

  function tabButton(tab, inMenu) {
    return (
      <button
        key={tab.key}
        type="button"
        className={inMenu ? "tab-option" : "tab-button"}
        aria-pressed={tab.key === activeKey}
        onClick={() => {
          setOpen(false);
          if (inMenu) trigger.current.focus();
          onSelect(tab.key);
        }}
      >
        {tab.label}
      </button>
    );
  }

  return (
    <div className="tab-row" ref={row} onKeyDown={(event) => {
      if (open && event.key === "Escape") {
        setOpen(false);
        trigger.current.focus();
      }
    }}>
      <div className="tab-measurements" ref={measurements} aria-hidden="true">
        {tabs.map((tab) => <button key={tab.key} type="button" className="tab-button">{tab.label}</button>)}
        <button type="button" className="tab-button">{more}</button>
      </div>
      {tabs.slice(0, limit).map((tab) => tabButton(tab, false))}
      {overflow.length > 0 && (
        <button
          type="button"
          className={selected ? "tab-button tab-button-active" : "tab-button"}
          ref={trigger}
          title={selected?.label}
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen(!open)}
        >
          {more}
        </button>
      )}
      {open && overflow.length > 0 && (
        <div className="tab-dropdown" id={menuId}>
          {overflow.map((tab) => tabButton(tab, true))}
        </div>
      )}
    </div>
  );
}
