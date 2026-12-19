/** Redis cjson loses the distinction between [] and {}. The persisted webhooks
 * contract is a list; only its empty legacy object is safe to normalize. Keep
 * other fields and invalid nonempty objects untouched, so readers can reject
 * them rather than silently dropping destinations. No CAS/lease guards change. */
export const SESSION_CONFIG_JSON_LUA = `
local function encode_session_config(cfg)
 local hooks=cfg.webhooks
 if type(hooks)=='table' and next(hooks)==nil then
  cfg.webhooks=nil
  local encoded=cjson.encode(cfg)
  cfg.webhooks=hooks
  if encoded=='{}' then return '{"webhooks":[]}' end
  return string.sub(encoded,1,-2)..',"webhooks":[]}'
 end
 return cjson.encode(cfg)
end
`
