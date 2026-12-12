import { NonRetryableQueueError } from '../non_retryable_queue_error'
import { SendError } from '../send_error'

/** An accepted write may still commit: preserve its job, but never replay it automatically. */
export class StorageRpcOutcomeUnknown extends NonRetryableQueueError {
  readonly resultUncertain = true
  constructor() {
    super(new SendError(503, 'session_storage_result_uncertain'))
    this.name = 'StorageRpcOutcomeUnknown'
  }
}
