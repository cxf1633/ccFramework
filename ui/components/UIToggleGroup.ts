import { _decorator, Component, Layout, Node, Widget } from "cc";
import { UIToggle } from "./UIToggle";

const { ccclass, property } = _decorator;

@ccclass("UIToggleGroup")
export class UIToggleGroup extends Component {
    @property([UIToggle])
    public toggles: UIToggle[] = [];

    @property({ type: UIToggle, tooltip: "默认选中的 Toggle，留空则选第一个" })
    public defaultToggle: UIToggle | null = null;

    @property({ tooltip: "初始化时选中默认 Toggle；取消勾选则全部不选中" })
    public selectOnLoad: boolean = true;

    @property({ tooltip: "允许再次点击已选中的 Toggle，取消选中并隐藏全部 Panel" })
    public allowSwitchOff: boolean = false;

    @property({ type: [Node], tooltip: "Panel 节点列表，按下标与 Toggle 一一对应（一对一映射）" })
    public panels: Node[] = [];

    private selectedToggle: UIToggle | null = null;

    protected onLoad(): void {
        this.toggles.forEach((toggle) => toggle?.setGroup(this));

        const defaultToggle = this.selectOnLoad ? this.getDefaultToggle() : null;
        if (defaultToggle) {
            this.select(defaultToggle);
        } else {
            this.clearSelection();
        }
    }

    /** 取默认选中的 Toggle：配了且配得对就用它，否则退回第一个。 */
    private getDefaultToggle(): UIToggle | null {
        const configured = this.defaultToggle;
        if (configured && this.toggles.indexOf(configured) >= 0) {
            return configured;
        }

        return this.toggles.find((toggle) => !!toggle) ?? null;
    }

    protected onDestroy(): void {
        this.toggles.forEach((toggle) => {
            if (toggle?.isValid) {
                toggle.setGroup(null);
            }
        });
    }

    public select(toggle: UIToggle): void {
        if (this.toggles.indexOf(toggle) < 0) {
            return;
        }

        if (this.allowSwitchOff && this.selectedToggle === toggle) {
            this.clearSelection();
            return;
        }

        this.selectedToggle = toggle;
        this.toggles.forEach((item) => {
            item.setSelectedFromGroup(item === toggle);
        });
        this.refreshPanels();
    }

    public getSelected(): UIToggle | null {
        return this.selectedToggle;
    }

    /** 清空选中状态，同时隐藏本组关联的全部面板。 */
    public clearSelection(): void {
        this.selectedToggle = null;
        this.toggles.forEach((toggle) => toggle?.setSelectedFromGroup(false));
        this.refreshPanels();
    }

    /** 同步刷新 Toggle 根节点布局及选中背景的 Widget 对齐。 */
    public refreshLayout(): void {
        this.getComponent(Layout)?.updateLayout(true);
        this.toggles.forEach((toggle) => {
            toggle?.selectNode?.getComponent(Widget)?.updateAlignment();
        });
    }

    private refreshPanels(): void {
        const selectedIndex = this.selectedToggle
            ? this.toggles.indexOf(this.selectedToggle)
            : -1;

        this.panels.forEach((panel, index) => {
            if (panel?.isValid) {
                panel.active = index === selectedIndex;
            }
        });
    }
}
