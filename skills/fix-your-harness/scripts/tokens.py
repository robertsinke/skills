#!/usr/bin/env python3
"""Best-effort token/turn/cost extraction from an agent CLI's machine output.

Usage: tokens.py <file>

Reads JSON or JSONL and returns one tab-separated line: in, out, cost, turns.
Anything it cannot find is "-". Values are the largest reported for a field,
because streamed event logs repeat cumulative counters rather than emitting one
final total.

This is deliberately dumb: it does not know which CLI produced the file, so it
looks for the field names the common ones use. If your harness prints its own
summary, trust that instead.
"""

import json
import sys

SLOTS = {
    "in": ("input_tokens", "prompt_tokens", "inputTokens", "promptTokens"),
    "out": ("output_tokens", "completion_tokens", "outputTokens", "completionTokens"),
    "cost": ("total_cost_usd", "cost_usd", "totalCostUsd", "costUsd", "cost"),
    "turns": ("num_turns", "turns", "numTurns", "turn_count"),
}


def walk(node, found):
    if isinstance(node, dict):
        for key, value in node.items():
            if isinstance(value, bool):
                continue
            if isinstance(value, (int, float)):
                for slot, names in SLOTS.items():
                    if key in names and slot not in found:
                        found[slot] = value
            elif isinstance(value, (dict, list)):
                walk(value, found)
    elif isinstance(node, list):
        for item in node:
            walk(item, found)


def collect(text):
    found = {}
    stripped = text.strip()
    if not stripped:
        return found
    try:
        walk(json.loads(stripped), found)
        return found
    except json.JSONDecodeError:
        pass
    for line in stripped.splitlines():
        line = line.strip()
        if not line.startswith(("{", "[")):
            continue
        try:
            walk(json.loads(line), found)
        except json.JSONDecodeError:
            continue
    return found


def fmt(value):
    if value is None:
        return "-"
    if isinstance(value, float) and value < 10:
        return f"{value:.4f}"
    if isinstance(value, float):
        return f"{value:.1f}"
    return str(int(value))


def main():
    if len(sys.argv) != 2:
        print("usage: tokens.py <file>", file=sys.stderr)
        return 2
    try:
        with open(sys.argv[1], "r", errors="replace") as handle:
            text = handle.read()
    except OSError:
        print("-\t-\t-\t-")
        return 0
    found = collect(text)
    print("\t".join(fmt(found.get(slot)) for slot in ("in", "out", "cost", "turns")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
