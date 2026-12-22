import { Icon } from "@/components/Icon";
import { NextSection } from "@/components/NextSection";

export default function ActivitySection() {
  return (
    <>
      <h1 className="section-title">Activity</h1>
      <div className="act-nav admin-embed">
        <div className="act-tabs" id="act-tabs" role="tablist" aria-label="Activity views">
          <button
            type="button"
            className="act-tab"
            role="tab"
            id="act-tab-app"
            data-tab="app"
            aria-controls="act-panel-app"
            aria-selected="true"
          >
            <Icon name="chart-line" />
            <span>App activity</span>
          </button>
          <button
            type="button"
            className="act-tab"
            role="tab"
            id="act-tab-session"
            data-tab="session"
            aria-controls="act-panel-session"
            aria-selected="false"
            tabIndex={-1}
          >
            <Icon name="user" />
            <span>Session activity</span>
          </button>
        </div>
        <div className="admin-controls" id="app-act-controls" hidden>
          <div className="admin-window" id="app-act-window" role="group" aria-label="Reporting window">
            <button type="button" className="admin-window-btn" data-days="7" aria-pressed="false">
              7 days
            </button>{" "}
            <button type="button" className="admin-window-btn" data-days="30" aria-pressed="true">
              30 days
            </button>{" "}
            <button type="button" className="admin-window-btn" data-days="90" aria-pressed="false">
              90 days
            </button>{" "}
            <button type="button" className="admin-window-btn" data-days="365" aria-pressed="false">
              1 year
            </button>{" "}
            <button
              type="button"
              className="admin-window-btn"
              id="app-act-custom-btn"
              data-custom="true"
              aria-pressed="false"
              aria-haspopup="dialog"
              aria-expanded="false"
            >
              <span>Custom</span>
            </button>
          </div>
          <span className="admin-updated" id="app-act-updated" role="status" />{" "}
          <button
            type="button"
            className="admin-refresh"
            id="app-act-refresh"
            title="Refresh app activity"
            aria-label="Refresh app activity"
          >
            <Icon name="rotate-right" />
          </button>
        </div>
      </div>
      <div className="act-panel admin-embed" id="act-panel-app" role="tabpanel" aria-labelledby="act-tab-app">
        <p className="act-panel-intro">Aggregate site metrics, device mix, and assistant usage across recent visits.</p>
        <div className="admin-panel" id="app-act-overview" />
      </div>
      <div className="act-panel" id="act-panel-session" role="tabpanel" aria-labelledby="act-tab-session" hidden>
        <p className="act-panel-intro">
          Live telemetry trace of your current visit: Browser → FastAPI → Kafka → PostgreSQL.
        </p>
        <div className="act-bar">
          <span className="act-bar-identity">
            <span className="act-live" id="act-live" data-status="connected" role="status" aria-live="polite">
              <span className="act-live-dot" aria-hidden="true" />
              <span id="act-live-label">Live</span>
            </span>
            <button
              type="button"
              className="act-session"
              id="activity-session-pill"
              aria-label="Copy the full session ID"
              disabled
            >
              <span className="act-session-label">Session</span>
              <span className="act-session-value" id="current-session-id">
                —
              </span>
              <Icon name="copy" />
            </button>
          </span>
          <div className="act-chain no-swipe">
            <span className="act-stage" id="act-stage-browser" data-health="idle">
              <i className="act-stage-dot" aria-hidden="true" />
              Browser
            </span>
            <span className="act-chain-link" aria-hidden="true" />
            <span className="act-stage" id="act-stage-api" data-health="idle">
              <i className="act-stage-dot" aria-hidden="true" />
              API
            </span>
            <span className="act-chain-link" aria-hidden="true" />
            <span className="act-stage" id="act-stage-kafka" data-health="idle">
              <i className="act-stage-dot" aria-hidden="true" />
              Kafka
            </span>
            <span className="act-chain-link" aria-hidden="true" />
            <span className="act-stage" id="act-stage-postgres" data-health="idle">
              <i className="act-stage-dot" aria-hidden="true" />
              Postgres
            </span>
            <span className="act-chain-latency" title="Round-trip time of the last API request, minus server time">
              <b id="act-latency">—</b> ms
            </span>
          </div>
          <button type="button" className="act-refresh" id="activity-refresh-btn" title="Refresh">
            <Icon name="sync-alt" />
            <span className="act-refresh-label">Refresh</span>
          </button>
        </div>
        <div className="act-shape">
          <div className="act-card act-visit">
            <div className="act-stats" id="act-stats" aria-busy="true">
              <div className="act-stat act-stat-lead">
                <span className="act-stat-value" id="act-stat-total">
                  0
                </span>
                <span className="act-stat-label">Events recorded</span>
              </div>
              <div className="act-stat">
                <span className="act-stat-value" id="act-stat-duration">
                  —
                </span>
                <span className="act-stat-label">Time on site</span>
              </div>
              <div className="act-stat">
                <span className="act-stat-value" id="act-stat-paths">
                  0
                </span>
                <span className="act-stat-label">Sections visited</span>
              </div>
            </div>
            <div className="act-timeline">
              <div className="act-timeline-head">
                <h2 className="act-card-title">Your visit, minute by minute</h2>
                <span className="act-timeline-hint">Select a bar to filter</span>
              </div>
              <div
                className="act-timeline-plot"
                id="act-timeline"
                role="group"
                aria-label="Session timeline. Each bar is a slice of your visit; select one to filter the log."
              />
              <div className="act-timeline-axis">
                <span id="act-tl-from">start</span>
                <span>now</span>
              </div>
              <ul className="act-key">
                <li data-fam="nav">
                  <i aria-hidden="true" />
                  Navigation
                </li>
                <li data-fam="tap">
                  <i aria-hidden="true" />
                  Interaction
                </li>
                <li data-fam="pref">
                  <i aria-hidden="true" />
                  Preference
                </li>
                <li data-fam="reach">
                  <i aria-hidden="true" />
                  Contact
                </li>
                <li data-fam="sys">
                  <i aria-hidden="true" />
                  System
                </li>
              </ul>
            </div>
          </div>
          <div className="act-card act-paths">
            <h2 className="act-card-title">Where you went</h2>
            <div className="act-paths-list" id="activity-funnel" />
          </div>
        </div>
        <div className="act-card act-filters">
          <label className="act-search">
            <span className="sr-only">Search your events</span>
            <Icon name="magnifying-glass" />
            <input
              type="search"
              id="act-search-input"
              autoComplete="off"
              placeholder="Search a section, a command or event data…"
            />
          </label>
          <div className="act-families" id="act-families" role="group" aria-label="Filter by event family" />
        </div>
        <div id="act-active-filters" className="act-active-wrap" />
        <div className="act-card act-log">
          <ul className="act-stream" id="act-stream" data-state="loading" />
          <div className="act-stream-foot">
            <p className="act-stream-status" id="act-stream-status" role="status" aria-live="polite" />
            <button type="button" className="act-more" id="act-show-more" hidden>
              Show more
            </button>
          </div>
        </div>
      </div>
      <noscript>
        <div className="noscript-message noscript-message--accent">
          <Icon name="exclamation-circle" className="noscript-message__icon" />
          <p>JavaScript is required to view your session activity.</p>
        </div>
      </noscript>
      <NextSection to="contact" />
    </>
  );
}
