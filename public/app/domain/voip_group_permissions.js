export const voipGroupPermissionsPayload = (data, ids, prefix) => Object.fromEntries(ids.filter(id => data.has(`${prefix}PermissionFields:${id}`)).map(id => [id, {
        inbound: data.has(`${prefix}Inbound:${id}`),
        outbound: data.has(`${prefix}Outbound:${id}`),
    }]));
