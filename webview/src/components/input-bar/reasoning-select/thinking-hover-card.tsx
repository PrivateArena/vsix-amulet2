import type { ModelInfo, ThinkingLevel } from '../../../../../shared/protocol';
import { thinkingLabel } from '../../../constants/thinking-level';
import {
  effectiveThinkingLevelOf,
  reasoningMapOf,
  samplingPresetsOf,
} from './thinking-config';
import './thinking-dropdown.scss';

function tokenCount(value: unknown): string | null {
  const count = Number(value);
  if (!Number.isFinite(count) || count <= 0) return null;
  return count.toLocaleString();
}

export function ThinkingHoverCard({
  model,
  value,
  rememberedFor,
}: {
  model: ModelInfo;
  value: ThinkingLevel | null;
  rememberedFor?: string | null;
}) {
  const context = tokenCount(model.contextWindow);
  const maxTokens = tokenCount(model.maxTokens);
  const presets = samplingPresetsOf(model, value);
  const effective = effectiveThinkingLevelOf(model, value);
  const requested = value ?? 'off';
  const reasoningMap = reasoningMapOf(model);

  return (
    <div className="thinking-hover-card">
      <div className="thinking-hover-head">
        <div className="thinking-hover-title">{model.name || model.id}</div>
        <div className="thinking-hover-sub">
          {model.provider}/{model.id}
        </div>
      </div>
      <dl className="thinking-hover-rows">
        <div className="thinking-hover-row">
          <dt>Thinking</dt>
          <dd>{value ? thinkingLabel(value) : 'Model default'}</dd>
        </div>
        {effective !== requested && (
          <div className="thinking-hover-row">
            <dt>Sampling level</dt>
            <dd>
              {thinkingLabel(effective)} (clamped from{' '}
              {thinkingLabel(requested)})
            </dd>
          </div>
        )}
        {context && (
          <div className="thinking-hover-row">
            <dt>Context</dt>
            <dd>{context} tokens</dd>
          </div>
        )}
        {maxTokens && (
          <div className="thinking-hover-row">
            <dt>Max output</dt>
            <dd>{maxTokens} tokens</dd>
          </div>
        )}
        {typeof model.api === 'string' && model.api && (
          <div className="thinking-hover-row">
            <dt>API</dt>
            <dd>{model.api}</dd>
          </div>
        )}
        <div className="thinking-hover-row">
          <dt>Reasoning</dt>
          <dd>
            {model.reasoning == null
              ? 'Not reported'
              : model.reasoning
                ? 'Enabled'
                : 'Disabled'}
          </dd>
        </div>
      </dl>
      <div className="thinking-hover-section">
        <div className="thinking-hover-section-title">Sampling presets</div>
        <div className="thinking-hover-presets">
          {presets.map((preset) => (
            <div
              key={preset.id}
              className={`thinking-hover-preset${preset.current ? ' is-current' : ''}`}>
              <div className="thinking-hover-preset-label">
                <span>{preset.label}</span>
              </div>
              <div className="thinking-hover-preset-values">
                {preset.values.length > 0 ? (
                  preset.values.map((entry) => (
                    <span className="thinking-hover-param" key={entry.key}>
                      <span className="thinking-hover-param-key">
                        {entry.key}
                      </span>
                      <span className="thinking-hover-param-value">
                        {entry.value}
                      </span>
                    </span>
                  ))
                ) : (
                  <span className="thinking-hover-empty">
                    No sampling values
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
      {reasoningMap.length > 0 && (
        <div className="thinking-hover-section">
          <div className="thinking-hover-section-title">
            Provider reasoning map
          </div>
          <div className="thinking-hover-map">
            {reasoningMap.map((entry) => (
              <div className="thinking-hover-map-row" key={entry.level}>
                <span>{thinkingLabel(entry.level as ThinkingLevel)}</span>
                <span>
                  {entry.mapped == null ? 'Unsupported' : `→ ${entry.mapped}`}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="thinking-hover-foot">
        {rememberedFor && <div>Remembered for {rememberedFor}</div>}
        <div>Level values override the model default</div>
      </div>
    </div>
  );
}
