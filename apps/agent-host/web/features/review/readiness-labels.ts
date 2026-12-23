import { DeliveryReadinessReason } from '../../../src/ui-contract.js';

export const DELIVERY_READINESS_LABELS: Record<
  DeliveryReadinessReason,
  string
> = {
  [DeliveryReadinessReason.READY]: '审阅与必需验证已满足，可以批准写入。',
  [DeliveryReadinessReason.NO_REVIEW_ITEMS]: '当前候选没有可审阅的变更项。',
  [DeliveryReadinessReason.REVIEW_REQUIRED]: '仍有未审阅变更项，需逐项审阅。',
  [DeliveryReadinessReason.VERIFICATION_NOT_CONFIGURED]:
    '当前未配置自动隔离验证。',
  [DeliveryReadinessReason.VERIFICATION_REQUIRED]:
    '尚未完成当前候选的必需隔离验证。',
  [DeliveryReadinessReason.VERIFICATION_RUNNING]:
    '隔离验证正在运行中，请等待结果。',
  [DeliveryReadinessReason.VERIFICATION_POLICY_CHANGED]:
    '验证策略已变更，需针对当前候选重新验证。',
  [DeliveryReadinessReason.CONFLICT]: '存在目标冲突，请先处理冲突或返工。',
  [DeliveryReadinessReason.DELIVERY_PENDING]:
    '存在待完成的交付记录，请先恢复或撤回。',
  [DeliveryReadinessReason.DELIVERED]: '当前候选已完成交付写入。',
  [DeliveryReadinessReason.DIRECTORY_WRITE_STARTED]:
    '目录写入已开始，无法撤回，请继续完成写入。',
};
