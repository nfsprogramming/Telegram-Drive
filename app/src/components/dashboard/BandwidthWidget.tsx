import { RefreshCw } from 'lucide-react';
import { formatBytes } from '../../utils';

interface BandwidthWidgetProps {
    totalStorage: number | null;
    isCalculating: boolean;
    onCalculate: () => void;
}

const TOTAL_STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024 * 1024; // 1 TB

export function BandwidthWidget({ totalStorage, isCalculating, onCalculate }: BandwidthWidgetProps) {
    const usedBytes = Math.max(0, totalStorage ?? 0);
    const rawPercent = (usedBytes / TOTAL_STORAGE_LIMIT_BYTES) * 100;
    const percent = Math.min(rawPercent, 100);
    const percentLabel = totalStorage === null ? '—' : usedBytes === 0 ? '0%' : rawPercent < 0.1 ? '<0.1%' : `${rawPercent.toFixed(1)}%`;

    return (
        <div className="mt-3 bg-telegram-surface rounded-xl p-3 border border-telegram-border shadow-sm text-xs space-y-2">
            <div className="flex items-center justify-between text-telegram-subtext">
                <span>Total Storage Used</span>
                <div className="flex items-center gap-2">
                    <span className="font-semibold text-telegram-text tabular-nums">{percentLabel}</span>
                    <button
                        onClick={onCalculate}
                        disabled={isCalculating}
                        className="hover:text-telegram-text transition-colors disabled:opacity-50"
                        title="Refresh storage size"
                        aria-label="Refresh storage size"
                    >
                        <RefreshCw className={`w-3 h-3 ${isCalculating ? 'animate-spin' : ''}`} />
                    </button>
                </div>
            </div>
            <div
                role="progressbar"
                aria-label="Total storage used"
                aria-valuenow={Math.round(percent)}
                aria-valuemin={0}
                aria-valuemax={100}
                className="w-full bg-telegram-tile border border-telegram-border rounded-full h-2 overflow-hidden"
            >
                <div
                    className={`bg-telegram-primary h-full rounded-full transition-all duration-500 ease-out ${isCalculating ? 'animate-pulse' : ''}`}
                    style={{ width: `${percent}%`, minWidth: totalStorage !== null && usedBytes > 0 ? '6px' : '0px' }}
                />
            </div>
            <div className="flex items-center justify-between text-[11px] text-telegram-subtext tabular-nums">
                {isCalculating ? (
                    <span className="flex items-center gap-1.5 text-telegram-text">
                        <RefreshCw className="w-3 h-3 animate-spin" /> Calculating...
                    </span>
                ) : totalStorage === null ? (
                    <button onClick={onCalculate} className="text-telegram-primary font-medium hover:underline">
                        Calculate
                    </button>
                ) : (
                    <span>{formatBytes(usedBytes)}</span>
                )}
                <span>1 TB</span>
            </div>
        </div>
    );
}
