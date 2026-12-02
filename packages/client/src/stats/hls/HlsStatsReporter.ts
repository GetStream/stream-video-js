import type { HLSPlayer } from '../../hls/HLSPlayer';
import { getSdkName, getSdkVersion } from '../utils';
import { generateUUIDv4, sleep } from '../../coordinator/connection/utils';
import type { ClientDetails } from '../../gen/video/sfu/models/models';
import type { StreamClient } from '../../coordinator/connection/client';
import type {
  HLSPlaybackStats,
  HLSPlayerEvent,
  HLSStatsOptionsShim,
  ReportHLSStatsRequest,
} from '../../gen/shims';
import type { StatsOptions } from '../../gen/coordinator';
import { hasPending, withoutConcurrency } from '../../helpers/concurrency';
import { videoLoggerSystem } from '../../logger';

type ReportedPlayer = Pick<HLSPlayer, 'stats' | 'getMetrics'>;

export type HlsStatsReporterOptions = {
  options: StatsOptions & HLSStatsOptionsShim;
  statsToken: string;
  callSessionId: string;
  callType: string;
  callId: string;
  unifiedSessionId: string;
  clientDetails: ClientDetails;
  /** The player's tracer and live readings: all the reporter reads. */
  player: ReportedPlayer;
};

type Report = Pick<
  ReportHLSStatsRequest,
  'type' | 'stats' | 'end_reason' | 'error_code'
>;

const RETRY_DELAYS_MS = [1000, 2000, 4000];

/**
 * Reports one HLS playback session to `hls_stats`: `started`, `stats` every
 * interval, and `ended`. `started` and `ended` are retried; a refused stats
 * token stops reporting.
 */
export class HlsStatsReporter {
  private readonly logger = videoLoggerSystem.getLogger('HlsStatsReporter');

  private readonly streamClient: StreamClient;
  private readonly url: string;
  private readonly player: ReportedPlayer;
  private readonly reportingIntervalMs: number;
  private readonly session: Omit<ReportHLSStatsRequest, 'type' | 'timestamp'>;

  private intervalId: NodeJS.Timeout | undefined;
  private readonly statsConcurrencyTag = Symbol('hlsStatsReporter');
  private isStarted = false;
  private isStopped = false;
  private isTokenRefused = false;

  constructor(
    streamClient: StreamClient,
    {
      options,
      statsToken,
      callSessionId,
      callType,
      callId,
      unifiedSessionId,
      clientDetails,
      player,
    }: HlsStatsReporterOptions,
  ) {
    this.streamClient = streamClient;
    this.url = `/call/${encodeURIComponent(callType)}/${encodeURIComponent(callId)}/hls_stats`;
    this.player = player;
    this.reportingIntervalMs =
      options.reporting_hls_interval_ms ||
      options.reporting_interval_ms ||
      10_000;

    const { sdk, browser, os } = clientDetails;
    this.session = {
      stats_token: statsToken,
      call_session_id: callSessionId,
      user_session_id: generateUUIDv4(),
      unified_session_id: unifiedSessionId,
      sdk: getSdkName(sdk),
      sdk_version: getSdkVersion(sdk),
      browser: browser?.name || undefined,
      browser_version: browser?.version || undefined,
      os: os?.name || undefined,
      os_version: os?.version || undefined,
    };
  }

  /**
   * When the player starts loading: sends `started` and starts the `stats`
   * reports. The first frame is the tracer's `first_frame` event.
   */
  start = () => {
    if (this.isStarted || this.isStopped) return;

    this.isStarted = true;
    void this.send({ type: 'started' }, true);

    this.intervalId = setInterval(() => {
      if (hasPending(this.statsConcurrencyTag)) return;
      void this.send({ type: 'stats', stats: this.sample() });
    }, this.reportingIntervalMs);
  };

  /** Sends `ended`, closing what `started` opened. */
  stop = async () => {
    if (this.isStopped) return;

    this.isStopped = true;
    clearInterval(this.intervalId);

    if (!this.isStarted) return;

    const errorCode = this.player.stats.getErrorCode();
    await this.send(
      {
        type: 'ended',
        stats: this.sample(),
        end_reason: errorCode ? 'error' : 'left',
        error_code: errorCode,
      },
      true,
    );
  };

  private sample = (): HLSPlaybackStats => ({
    ...this.player.stats.sample(),
    ...this.player.getMetrics(),
  });

  private send = (report: Report, retry = false) => {
    const timestamp = Date.now();

    return withoutConcurrency(this.statsConcurrencyTag, async () => {
      for (let attempt = 0; ; attempt++) {
        if (this.isTokenRefused) return;
        const events = this.player.stats.take();
        try {
          await this.streamClient.doAxiosRequest('post', this.url, {
            ...this.session,
            ...report,
            timestamp,
            events: events.snapshot.map(([type, , data, eventTimestamp]) => ({
              type,
              timestamp: eventTimestamp,
              // the HLS tracer records objects only
              data: (data ?? undefined) as HLSPlayerEvent['data'],
            })),
          } satisfies ReportHLSStatsRequest);

          return;
        } catch (err) {
          const status = (err as { status?: number }).status;
          if (status === 403) {
            this.isTokenRefused = true;
            clearInterval(this.intervalId);
          }
          const retryable =
            !status || status === 408 || status === 429 || status >= 500;

          if (retryable) events.rollback();
          if (!retry || !retryable || attempt >= RETRY_DELAYS_MS.length) {
            this.logger.warn(`Failed to send the ${report.type} report`, err);
            return;
          }
          await sleep(RETRY_DELAYS_MS[attempt]);
        }
      }
    });
  };
}
