import type { ProgrammingSubmission, ResultDTO, SubmissionProcessingMessage } from '@extension/domain';

export interface WebSocketMessageHandler {
    onNewResult?: (result: ResultDTO) => void;
    onNewAthenaResult?: (result: ResultDTO) => void;
    onNewSubmission?: (submission: ProgrammingSubmission) => void;
    onSubmissionProcessing?: (message: SubmissionProcessingMessage) => void;
}
