import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type {
  ExplicitUpstreamFeedbackSubmitArgs,
  FeedbackSubmitResult
} from '../../../shared/feedback/feedback-submit-contract'

export const feedbackApi = {
  submit: (args: ExplicitUpstreamFeedbackSubmitArgs): Promise<FeedbackSubmitResult> =>
    ipcRenderer.invoke('feedback:submit', args)
} satisfies PreloadApi['feedback']
