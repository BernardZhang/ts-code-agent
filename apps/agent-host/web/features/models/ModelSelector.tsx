import { useEffect } from 'react';
import { useStore } from 'zustand';
import type { HostClient } from '../../api/index.js';
import { Button, Select } from '../../components/ui/index.js';
import type { ModelPreferenceStore } from '../../stores/index.js';
import { useModelsQuery } from './queries.js';

export interface ModelSelectorProps {
  client: HostClient;
  modelStore: ModelPreferenceStore;
  disabled?: boolean;
}

export function ModelSelector({
  client,
  modelStore,
  disabled,
}: ModelSelectorProps) {
  const modelsQuery = useModelsQuery(client);
  const selectedModel = useStore(modelStore, (state) => state.selectedModel);
  const selectModel = useStore(modelStore, (state) => state.selectModel);
  const reconcileWithCatalog = useStore(
    modelStore,
    (state) => state.reconcileWithCatalog,
  );

  useEffect(() => {
    if (modelsQuery.data) {
      reconcileWithCatalog(modelsQuery.data);
    }
  }, [modelsQuery.data, reconcileWithCatalog]);

  if (modelsQuery.isError) {
    return (
      <span
        role="status"
        className="inline-flex items-center gap-1.5 text-xs text-destructive"
      >
        <span>模型列表加载失败</span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void modelsQuery.refetch()}
          className="h-6 px-2 text-[11px]"
        >
          重试
        </Button>
      </span>
    );
  }

  const models = modelsQuery.data?.models ?? [];
  if (!modelsQuery.isLoading && models.length === 0) {
    return (
      <span role="status" className="text-xs text-warning">
        未发现可用模型
      </span>
    );
  }

  return (
    <Select
      aria-label="模型"
      disabled={disabled || modelsQuery.isLoading || models.length === 0}
      value={selectedModel ?? models[0] ?? ''}
      onValueChange={(value) => selectModel(value || null)}
      options={models.map((model) => ({ value: model, label: model }))}
      className="h-8 min-w-36 text-xs"
    />
  );
}
