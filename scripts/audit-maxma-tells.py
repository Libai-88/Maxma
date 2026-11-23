#!/usr/bin/env python3
"""Run the external `ai-design-tells` live detector against Maxma.

This wraps the published harness rather than reimplementing it: the page is
rendered in Playwright, `scrape.EXTRACT_JS` reads computed styles, and
`scorer.score_signals` applies the calibrated Tell Score. Theme is pinned via
the app's own `maxma.theme` key before the measured navigation.

Usage:
  python scripts/audit-maxma-tells.py --base http://127.0.0.1:8000 \
    --theme flexoki-dark --routes / /cowork /appearance \
    --out artifacts/ui-refresh/audit/live-tells-dark.json
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from ai_design_tells.scrape import EXTRACT_JS
from ai_design_tells.scorer import score_signals

VIEWPORT = {"width": 1440, "height": 900}


def audit_one(page, base: str, route: str, theme: str) -> dict:
    page.goto(base + "/", wait_until="domcontentloaded", timeout=30000)
    page.evaluate("t => localStorage.setItem('maxma.theme', t)", theme)
    page.goto(base + route, wait_until="domcontentloaded", timeout=30000)
    # Model routing is a cold probe (~6.5s on first hit); measure the settled
    # page rather than the loading skeleton.
    page.wait_for_timeout(9000 if route == "/providers" else 2600)
    try:
        page.evaluate("document.fonts && document.fonts.ready")
    except Exception:
        pass
    page.wait_for_timeout(600)
    sig = page.evaluate(EXTRACT_JS)
    rep = score_signals(sig)
    return {
        "route": route,
        "theme": theme,
        "tell_score": round(rep.score, 1),
        "grade": rep.grade,
        "family_scores": {k: round(v, 1) for k, v in rep.family_scores.items()},
        "fired": [
            {
                "id": r.id,
                "name": r.name,
                "nickname": r.nickname,
                "weight": r.weight,
                "severity": r.severity,
                "evidence": r.evidence,
                "fix": r.fix,
            }
            for r in rep.results
            if r.fired
        ],
        "all": [
            {"id": r.id, "fired": r.fired, "severity": r.severity, "evidence": r.evidence}
            for r in rep.results
        ],
        "signals": {
            "font": sig.get("fonts", {}).get("body"),
            "purple_accents": sig.get("color", {}).get("purple_accents"),
            "blue_purple_gradients": sig.get("color", {}).get("blue_purple_gradients"),
            "focus_visible": sig.get("focus", {}).get("focus_visible"),
            "centered_fraction": sig.get("layout", {}).get("centered_fraction"),
            "glass": sig.get("surface", {}).get("glass_elements"),
        },
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8000")
    ap.add_argument("--theme", default="flexoki-dark")
    ap.add_argument("--routes", nargs="+", default=["/", "/cowork", "/appearance"])
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    rows = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        for route in args.routes:
            ctx = browser.new_context(viewport=VIEWPORT)
            page = ctx.new_page()
            try:
                rows.append(audit_one(page, args.base, route, args.theme))
                last = rows[-1]
                print(
                    f"{args.theme:14} {route:14} score={last['tell_score']:5.1f} "
                    f"fired={len(last['fired'])} {last['grade']}",
                    flush=True,
                )
            finally:
                ctx.close()
        browser.close()

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
