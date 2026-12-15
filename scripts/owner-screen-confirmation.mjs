// Explicit equivalent wording only. Never infer owner confirmation from a vague reply.
export function confirmsOwnerScreen(value) {
  return new Set([
    "I confirm these figures came from my own Muse invite screen.",
    "I confirm this figure is from my own Muse invite screen.",
    "I confirm this figure came from my own Muse invite screen.",
    "I confirm these figures are from my own Muse invite screen.",
    "I confirm these figures come from my own Muse invite screen."
  ]).has(String(value||"").trim());
}

// A separate confirmation is redundant only when the same identified owner
// already included explicit confirmation in a report being reviewed/published.
export function isRepeatedOwnerConfirmation(row,source) {
  if(!row||!source||row.id<=source.id||row.user?.login!==source.user?.login||
     !Number.isSafeInteger(row.user?.id)||row.user.id!==source.user?.id)return false;
  const only=/^Owner confirmation:\s*(.+)$/.exec(String(row.body||"").trim());
  if(!only||!confirmsOwnerScreen(only[1]))return false;
  const lines=String(source.body||"").split(/\r?\n/).map(x=>/^Owner confirmation:\s*(.+)$/.exec(x.trim())).filter(Boolean);
  return lines.length===1&&confirmsOwnerScreen(lines[0][1]);
}
