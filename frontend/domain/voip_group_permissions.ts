// The marker distinguishes rendered, unchecked switches from an older form
// which does not know about direction permissions. Older clients preserve them.
export const voipGroupPermissionsPayload = (data: FormData, ids: string[], prefix: 'extension' | 'group') =>
  Object.fromEntries(ids.filter(id => data.has(`${prefix}PermissionFields:${id}`)).map(id => [id, {
    inbound: data.has(`${prefix}Inbound:${id}`),
    outbound: data.has(`${prefix}Outbound:${id}`),
  }]))
