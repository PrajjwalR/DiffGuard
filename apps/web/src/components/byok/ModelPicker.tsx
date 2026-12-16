import type { ProviderModel } from '@ai-code-reviewer/shared';
import { useId, useState } from 'react';
import { formatContextWindow, isModelId } from '../../byok/providers';
import styles from './ProviderSettings.module.css';

/** Long lists (OpenRouter lists hundreds) get a filter field above the list. */
const FILTER_FROM = 12;

/**
 * Chooses a model from the ones a key can use, or, for a model the provider
 * does not list, a model ID typed by hand (the provider decides whether it
 * works; DiffGuard never claims it does).
 */
export function ModelPicker({
  models,
  value,
  onChange,
  label = 'Model',
}: {
  models: readonly ProviderModel[];
  value: string;
  onChange: (model: string) => void;
  label?: string;
}) {
  const listed = models.some((model) => model.id === value);
  const [custom, setCustom] = useState(value !== '' && !listed);
  const [filter, setFilter] = useState('');
  const selectId = useId();
  const filterId = useId();
  const customId = useId();
  const customHelpId = useId();

  const query = filter.trim().toLowerCase();
  const shown = query
    ? models.filter(
        (model) =>
          model.id === value ||
          model.id.toLowerCase().includes(query) ||
          model.label.toLowerCase().includes(query),
      )
    : models;
  const selected = models.find((model) => model.id === value);
  const customInvalid = custom && value !== '' && !isModelId(value);

  if (custom) {
    return (
      <div className={styles.field}>
        <label htmlFor={customId} className={styles.label}>
          {label} ID
        </label>
        <input
          id={customId}
          className={`${styles.input} ${styles.mono}`}
          value={value}
          onChange={(event) => {
            onChange(event.target.value.trim());
          }}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          aria-describedby={customHelpId}
          aria-invalid={customInvalid}
        />
        <p id={customHelpId} className={styles.help}>
          {customInvalid
            ? 'Use the ID exactly as the provider documents it: letters, digits, and . _ : - / only.'
            : 'For a model the provider does not list. The provider decides whether it can review code.'}{' '}
          <button
            type="button"
            className={styles.linkButton}
            onClick={() => {
              setCustom(false);
              onChange(models[0]?.id ?? '');
            }}
          >
            Choose from the list
          </button>
        </p>
      </div>
    );
  }

  return (
    <div className={styles.field}>
      {models.length >= FILTER_FROM && (
        <>
          <label htmlFor={filterId} className="visually-hidden">
            Filter models
          </label>
          <input
            id={filterId}
            className={styles.input}
            type="search"
            placeholder={`Filter ${String(models.length)} models`}
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
            }}
            autoComplete="off"
            spellCheck={false}
          />
        </>
      )}
      <label htmlFor={selectId} className={styles.label}>
        {label}
      </label>
      <select
        id={selectId}
        className={styles.select}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {shown.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label === option.id ? option.id : `${option.label} (${option.id})`}
          </option>
        ))}
      </select>
      <p className={styles.help}>
        {query && shown.length <= 1 && !shown.some((model) => model.id !== value)
          ? 'No other model matches. '
          : ''}
        {selected?.contextWindow
          ? `Context window: ${formatContextWindow(selected.contextWindow)}. `
          : ''}
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => {
            setCustom(true);
            onChange('');
          }}
        >
          Enter a model ID
        </button>
      </p>
    </div>
  );
}
