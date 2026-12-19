import { DATA_TTL } from '../../defaults'
import { getRedis } from '../redis'
import { SendError } from '../send_error'
import { messageRetentionMs } from './message_retention'
import { automationMessageIds, parseMessageAutomation, type MessageAutomation } from './automation_metadata'

export const automationKey = (phone: string, id: string) => `unoapi-message-automation:${phone}:${id}`

// Validate every alias before writing any of them. Replays never prolong retention.
export const BIND_MESSAGE_AUTOMATION_LUA = `
local ttl=tonumber(ARGV[2])
for _,key in ipairs(KEYS) do
  local old=redis.call('GET',key)
  if old and old~=ARGV[1] then return 0 end
  local remaining=redis.call('PTTL',key)
  if remaining>=0 then ttl=math.min(ttl,remaining) end
end
if ttl<=0 then return 0 end
for _,key in ipairs(KEYS) do
  if redis.call('EXISTS',key)==0 then redis.call('SET',key,ARGV[1],'PX',ttl) end
end
return 1
`

export async function bindRedisMessageAutomation(phone: string, id: string, value: MessageAutomation, aliases: string[] = []): Promise<void> {
  const automation = parseMessageAutomation(value)
  if (!automation) throw new SendError(400, 'automation_invalid')
  const keys = automationMessageIds(id, aliases).map(alias => automationKey(phone, alias))
  const result = await (await getRedis()).eval(BIND_MESSAGE_AUTOMATION_LUA, {
    keys, arguments: [JSON.stringify(automation), `${messageRetentionMs(DATA_TTL * 1000)}`],
  })
  if (Number(result) !== 1) throw new SendError(409, 'automation_conflict')
}

export async function loadRedisMessageAutomation(phone: string, id: string): Promise<MessageAutomation | undefined> {
  automationMessageIds(id)
  const value = await (await getRedis()).get(automationKey(phone, id))
  if (!value) return undefined
  try { return parseMessageAutomation(JSON.parse(value)) } catch { throw new SendError(503, 'automation_metadata_invalid') }
}
