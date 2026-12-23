"""Leest een uiautomator-dump van stdin en print het midden ("x y") van de knop met een van de gegeven teksten."""

import re
import sys
import xml.etree.ElementTree as ET

wanted = {t.lower() for t in sys.argv[1:]}
for node in ET.fromstring(sys.stdin.read()).iter("node"):
    if node.get("text", "").strip().lower() in wanted and node.get("clickable") == "true":
        x1, y1, x2, y2 = map(int, re.findall(r"-?\d+", node.get("bounds", "")))
        print((x1 + x2) // 2, (y1 + y2) // 2)
        break
