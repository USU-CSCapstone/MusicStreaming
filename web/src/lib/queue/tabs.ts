// The tabs the queue is shown under, in its panel and in the phone's player.

/** The tabs of the queue: what is coming, what has played, and the kept queues. */
export type QueueTab = 'upNext' | 'history' | 'kept';

/** The tabs below the phone's player: the queue's, and the lyrics. */
export type PlayerTab = QueueTab | 'lyrics';
