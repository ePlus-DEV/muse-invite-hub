// Explicit equivalent wording only. Never infer owner confirmation from a vague reply.
export function confirmsOwnerScreen(value) {
  return new Set([
    "I confirm these figures came from my own Muse invite screen.",
    "I confirm this figure is from my own Muse invite screen.",
    "I confirm this figure came from my own Muse invite screen.",
    "I confirm these figures are from my own Muse invite screen."
  ]).has(String(value||"").trim());
}
