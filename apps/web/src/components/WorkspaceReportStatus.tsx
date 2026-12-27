import type { WorkspaceReport } from '@skilldeck/core';
import type { WorkspaceMode, WorkspaceQuery } from '../api.js';
import { useI18n } from '../i18n.js';
import type { ReportFreshness } from '../workspace-requests.js';

interface WorkspaceReportStatusProps {
  report: WorkspaceReport;
  reportQuery: WorkspaceQuery;
  freshness: ReportFreshness;
}

/** Identify the actual last successful scan while another selection or refresh
 * is pending. This is display provenance only; no tool permissions or requests
 * depend on this component.
 */
export function WorkspaceReportStatus({ report, reportQuery, freshness }: WorkspaceReportStatusProps) {
  const { t } = useI18n();
  const modeLabel = (mode: WorkspaceMode) => ({
    demo: t('演示环境', 'Demo'),
    local: t('本机', 'My Machine'),
    custom: t('自定义目录', 'Custom'),
  })[mode];
  const previous = freshness !== 'current';
  const differentMode = report.mode !== reportQuery.mode;
  const emptyCustom = reportQuery.mode === 'custom' &&
    !reportQuery.customPath?.split(',').some((p) => p.trim());

  const badge = previous
    ? t('上次报告', 'Previous report')
    : differentMode
      ? t('返回来源不同', 'Returned source differs')
      : t('当前报告', 'Current report');

  return (
    <aside
      role="status"
      aria-label={t('工作区报告来源', 'Workspace report source')}
      className="card workspace-report-status"
      style={{
        padding: '0.65rem 0.85rem',
        gap: '0.35rem',
        fontSize: '0.8rem',
        minInlineSize: 0,
        overflowWrap: 'anywhere',
        borderColor: previous || differentMode ? 'var(--warn)' : undefined,
      }}
    >
      <div className="row-wrap">
        <span className="muted">{t('工作区报告来源', 'Workspace report source')}</span>
        <strong>{modeLabel(report.mode)}</strong>
        <span className={'badge ' + (previous || differentMode ? 'badge-warn' : 'badge-ok')}>{badge}</span>
        <time className="muted mono" dateTime={report.generatedAt}>{report.generatedAt}</time>
      </div>
      {report.mode === 'custom' && (
        <p className="muted">
          {t(
            '本份报告返回 ' + report.scannedSources.length + ' 个扫描根目录。请在总览的「已扫描配置根目录（严格只读）」核对。',
            'Discovery roots returned: ' + report.scannedSources.length + '. Check Scanned Discovery Roots (Read-Only) in Overview.',
          )}
        </p>
      )}
      {report.mode === 'local' && (
        <div className="muted">
          {reportQuery.includeBuiltin ? t('已请求含内置技能', 'Built-ins requested') : t('未请求内置技能', 'Built-ins not requested')}
        </div>
      )}
      {freshness === 'failed' && (
        <p>{t('最新扫描失败；这里是上次成功的工作区报告，不是本次扫描结果。', 'The latest scan failed; the last successful workspace report is still shown, not the latest scan result.')}</p>
      )}
      {freshness === 'previous' && (
        <p>{t('扫描来源已切换；新扫描成功前仍显示上次成功的工作区报告。', 'The selected source has changed; the last successful workspace report is shown until the new scan succeeds.')}</p>
      )}
      {freshness === 'refreshing' && (
        <p>{t('正在刷新；新扫描成功前仍显示上次成功的工作区报告。', 'Refreshing; the last successful workspace report is shown until the scan succeeds.')}</p>
      )}
      {differentMode && (
        <p>
          {t(
            '这份报告的请求来源为' + modeLabel(reportQuery.mode) + '，服务端返回' + modeLabel(report.mode) + '，不是所请求来源的报告。',
            "This report's request selected " + modeLabel(reportQuery.mode) + ', but the server returned ' + modeLabel(report.mode) + '. It is not a report for the requested source.',
          )}
          {emptyCustom && t(' 当时未提供自定义目录。', ' No custom directory was supplied for that request.')}
        </p>
      )}
    </aside>
  );
}
