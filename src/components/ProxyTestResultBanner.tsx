import type { CSSProperties } from 'react';
import { useI18n } from '../i18n';
import type { ProxyTestResult } from '../types/models';

interface Props {
  result: ProxyTestResult;
  style?: CSSProperties;
}

export function ProxyTestResultBanner({ result, style }: Props) {
  const { t } = useI18n();

  const barTone =
    result.verdict === 'ok' ? 'ok' : result.verdict === 'warn' ? 'warn' : 'error';

  const summaryText =
    result.verdict === 'ok'
      ? t('proxy.testOk', { latency: result.latencyMs })
      : result.verdict === 'warn'
        ? t('proxy.testWarn', { latency: result.latencyMs })
        : t('proxy.testFail', { latency: result.latencyMs });

  const agyChipLabel = result.antigravityReachable
    ? t('proxy.checkAgyOk')
    : t('proxy.checkAgyFail');

  const showRegionChip = result.antigravityReachable || Boolean(result.regionCode);

  let regionChipTone: 'ok' | 'warn' | 'muted' = 'muted';
  let regionChipLabel = t('proxy.checkRegionUnknown');
  if (result.regionStatus === 'supported' && result.regionCode) {
    regionChipTone = 'ok';
    regionChipLabel = t('proxy.checkRegionSupported', { code: result.regionCode });
  } else if (result.regionStatus === 'limited' && result.regionCode) {
    regionChipTone = 'ok';
    regionChipLabel = t('proxy.checkRegionLimited', { code: result.regionCode });
  } else if (result.regionStatus === 'unsupported') {
    regionChipTone = 'warn';
    if (result.regionCode === 'CN') {
      regionChipLabel = t('proxy.checkRegionCn');
    } else if (result.regionCode) {
      regionChipLabel = t('proxy.checkRegionUnsupported', { code: result.regionCode });
    } else {
      regionChipLabel = t('proxy.checkRegionBlocked');
    }
  }

  let regionHint = '';
  if (result.verdict !== 'fail') {
    if (result.regionStatus === 'unsupported') {
      if (result.regionCode === 'CN') {
        regionHint = t('proxy.hintRegionCn');
      } else if (result.regionCode) {
        regionHint = t('proxy.hintRegionUnsupported', { code: result.regionCode });
      } else {
        regionHint = t('proxy.hintRegionBlocked');
      }
    } else if (result.regionStatus === 'limited' && result.regionCode) {
      regionHint = t('proxy.hintRegionLimited', { code: result.regionCode });
    } else if (result.regionStatus === 'unknown') {
      regionHint = t('proxy.hintRegionUnknown');
    }
  }

  return (
    <div className={`notice-bar ${barTone}`} style={style}>
      <i className="dot" />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span>
          {summaryText} ·{' '}
          {result.effectiveUrl
            ? t('proxy.testVia', { url: result.effectiveUrl })
            : t('proxy.testDirect')}
        </span>
        <div className="proxy-check-chips">
          <span
            className={`proxy-check-chip ${result.antigravityReachable ? 'ok' : 'fail'}`}
          >
            {agyChipLabel}
          </span>
          {showRegionChip && (
            <span className={`proxy-check-chip ${regionChipTone}`}>{regionChipLabel}</span>
          )}
        </div>
        {result.verdict === 'fail' && result.message && (
          <span className="hint-line mono">{result.message}</span>
        )}
        {result.hint && <span className="hint-line">{result.hint}</span>}
        {regionHint && <span className="hint-line">{regionHint}</span>}
      </div>
    </div>
  );
}
