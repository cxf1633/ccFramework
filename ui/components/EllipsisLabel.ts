import { _decorator, Component, Label, UITransform } from 'cc';

const { ccclass, property } = _decorator;

/** 文本超出预设宽度时，截断并追加三个英文句点。 */
@ccclass('EllipsisLabel')
export class EllipsisLabel extends Component {
    private label: Label | null = null;
    private originalText = '';
    private displayedText = '';
    private maxWidth = 0;
    private lastWidth = 0;
    protected onLoad(): void {
        this.label = this.getComponent(Label);
        if (!this.label) {
            console.error(`[EllipsisLabel] 节点 ${this.node.name} 必须同时挂载 Label 组件。`);
            return;
        }
        const transform = this.label.node.getComponent(UITransform);
        this.maxWidth = transform?.width ?? 0;
        this.refresh();
    }

    protected lateUpdate(): void {
        if (this.label && this.label.string !== this.displayedText) {
            this.originalText = this.label.string;
            this.refresh();
            return;
        }
        const width = this.label?.node.getComponent(UITransform)?.width ?? 0;
        if (width !== this.lastWidth) {
            this.maxWidth = width;
            this.refresh();
        }
    }

    /** 设置原始文本，组件会根据 Label 的预设宽度自动截断。 */
    public setText(text: string | number): void {
        this.originalText = String(text ?? '');
        this.refresh();
    }

    /** 读取当前未截断的原始文本。 */
    public getText(): string {
        return this.originalText;
    }

    private refresh(): void {
        const label = this.label;
        if (!label?.isValid) return;

        if (!this.originalText && label.string) {
            this.originalText = label.string;
        }
        this.lastWidth = this.maxWidth;
        const text = this.originalText;
        if (!text || this.maxWidth <= 0) {
            label.string = text;
            this.displayedText = label.string;
            return;
        }

        label.string = text;
        label.updateRenderData(true);
        if (this.getRenderedWidth(label) <= this.maxWidth) {
            this.displayedText = label.string;
            return;
        }

        const suffix = '...';
        let low = 0;
        let high = text.length;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            label.string = text.slice(0, middle) + suffix;
            label.updateRenderData(true);
            if (this.getRenderedWidth(label) <= this.maxWidth) low = middle;
            else high = middle - 1;
        }
        label.string = text.slice(0, low) + suffix;
        this.displayedText = label.string;
    }

    private getRenderedWidth(label: Label): number {
        const transform = label.node.getComponent(UITransform);
        if (!transform) return 0;

        const originalWidth = transform.width;
        const originalOverflow = label.overflow;
        label.overflow = Label.Overflow.NONE;
        transform.width = Math.max(originalWidth, 100000);
        label.updateRenderData(true);
        const renderedWidth = transform.contentSize.width;
        transform.width = originalWidth;
        label.overflow = originalOverflow;
        label.updateRenderData(true);
        return renderedWidth;
    }
}
