---
name: openbudget-figma-implementation
description: Implement an agreed Figma screen or interaction as OpenBudget UI code. Use when a design reference is the input and application code is the deliverable.
---

# Implement a Figma design in OpenBudget

1. Read the applicable workspace rules and identify the target route, reference
   frame, viewport, and interaction states. Use the client's Figma
   design-to-code workflow when available. With screenshots or a written
   spec, identify any design details that cannot be confirmed.
2. Map the design to React Aria Components, the owned Material 3 Expressive
   UI kit, shared tokens, form and query
   patterns, and the typed API client. Check contract support before adding
   behavior depicted in the design. Keep layout changes within the agreed flow.
3. Implement interactions and relevant loading, empty, error, and validation
   states. Compare the rendered result with the reference at the agreed sizes
   and check focus order, long translations, and theme behavior as applicable.
4. Return the reference frame, checked viewports and states, tests run, and any
   material difference or missing comparison evidence.
