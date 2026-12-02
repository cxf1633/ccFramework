import { _decorator, Component, Enum, Node, ScrollView, UITransform, instantiate, Prefab, Vec2, warn } from 'cc';
const { ccclass, property } = _decorator;

export enum VirtualGridListCreateMode {
    Reuse = 0,
    CreateAll = 1,
}

/**
 * 分组列表里的一行。
 *
 * 普通列表（`init`）的每一行都是统一高度、统一预制体；
 * 分组列表（`initEntries`）允许每行单独指定预制体（或节点模板）和高度，用来插「分组标题」这类非数据行
 * （典型场景：电话簿里 A/B/C 分组的标题行，或者俱乐部按角色分块时的块标题）。
 * 分组列表只支持纵向、单列。
 */
export interface VirtualGridEntry {
    /** 这一行使用的预制体；不传用组件上配置的 cellPrefab。 */
    prefab?: Prefab;
    /**
     * 这一行使用的节点模板（`instantiate(node)` 克隆）。
     *
     * 适合标题行直接复用界面里现成的一个 Label 节点，不必单独做标题预制体；
     * 优先级高于 `prefab`。模板节点可以放在界面里并保持隐藏。
     * 不传时，`kind === 'header'` 的行会用组件上配置的 `headerTemplate`。
     */
    template?: Node;
    /** 这一行的高度；不传时 header 行用 headerHeight，其余用 cellHeight。 */
    height?: number;
    /** 业务自定义标记，回调时原样带回（例如 'header' / 'cell'）。 */
    kind?: string;
    /** 业务数据，回调时原样带回。 */
    data?: any;
}

@ccclass('VirtualGridList')
export class VirtualGridList extends Component {

    @property(Prefab)
    cellPrefab: Prefab = null!;

    @property({ type: Enum(VirtualGridListCreateMode), tooltip: '复用：只创建可见项；全部创建：为每项保留独立节点' })
    public createMode: VirtualGridListCreateMode = VirtualGridListCreateMode.Reuse;

    /**
     * 分组标题行模板。
     *
     * 设置了它以后，`initEntries` 里 `kind === 'header'` 且没有单独传 `template` 的行
     * 会克隆这个节点当标题行——其他列表想“带标题”时，只要给组件配上模板即可。
     */
    @property({ type: Node, tooltip: '分组标题行模板；kind === "header" 且未单独传 template 时使用' })
    public headerTemplate: Node | null = null;

    /** 分组标题行默认高度（entry.height 没传时使用） */
    @property({ tooltip: '分组标题行默认高度（entry.height 没传时使用）' })
    public headerHeight: number = 56;

    @property({ tooltip: "下拉/右拉触发刷新的临界距离" })
    public pullRefreshThreshold: number = 80;

    @property
    private _cellWidth: number = 200;
    @property({ tooltip: "每个单元格的宽度" })
    get cellWidth() { return this._cellWidth; }
    set cellWidth(value: number) { this._cellWidth = value; this._forceUpdate = true; this.updateLayout(); }

    @property
    private _cellHeight: number = 200;
    @property({ tooltip: "每个单元格的高度" })
    get cellHeight() { return this._cellHeight; }
    set cellHeight(value: number) { this._cellHeight = value; this._forceUpdate = true; this.updateLayout(); }

    @property({ tooltip: "不足一屏时强制居中" })
    public forceCenter: boolean = false;

    public onReachTop: Function | null = null;
    public onReachBottom: Function | null = null;
    /**
     * 可见范围变化回调
     * @param startIndex 当前可见区域的起始索引
     * @param endIndex 当前可见区域的结束索引
     * @param visibleIndices 当前可见的所有索引数组
     */
    public onVisibleRangeChanged: ((startIndex: number, endIndex: number, visibleIndices: number[]) => void) | null = null;

    private bInited: boolean = false;
    private _firstInit: boolean = true;
    private _scrollView: ScrollView = null!;
    private _content: Node = null!;
    private _contentUITrans: UITransform = null!;
    private _viewSize: Vec2 = new Vec2();

    private _cellPool: Node[] = [];
    private _cellsInUse: Map<number, Node> = new Map();

    private _dataCount: number = 0;
    private _columnCount: number = 1;
    private _onUpdateItem: ((item: Node, index: number) => void) | null = null;
    private _initVersion: number = 0;

    private _startIndex: number = -1;
    private _endIndex: number = -1;
    private _sidePadding: number = 0;
    private _topPadding: number = 0;

    private _isAtTop: boolean = false;
    private _isAtBottom: boolean = false;
    private _forceUpdate: boolean = false;

    private _lastOffset: number = -9999;
    private _offsetY: number = 0;
    private _offsetX: number = 0;

    /** 已经提示过「ScrollView 未就绪」，避免每帧刷屏 */
    private _warnedScrollViewMissing: boolean = false;

    /** 因为节点未激活而跳过的刷新，等组件激活后补一次 */
    private _pendingRefresh: boolean = false;

    /** 等着应用的跳转索引（<0 表示没有）：布局还没出来时先记着，等布局做完再滚 */
    private _pendingScrollIndex: number = -1;

    /** 最近一次 scrollToIndex 请求的索引（<0 表示没请求过）：首次 init 后就不再自动回到最前，免得把跳转覆盖掉 */
    private _requestedScrollIndex: number = -1;

    /* ---------------------------- 分组列表 ---------------------------- */

    /** 当前是否分组列表模式（initEntries） */
    private _grouped: boolean = false;

    /** 分组列表的行数据 */
    private _entries: VirtualGridEntry[] = [];

    /** 每行顶部相对 content 顶部的偏移（前缀和，单位像素） */
    private _entryOffsets: number[] = [];

    /** 每行的高度 */
    private _entryHeights: number[] = [];

    /** 所有行加起来的总高度 */
    private _entryTotalHeight: number = 0;

    /** 分组列表的逐行回调 */
    private _onUpdateEntry: ((node: Node, entry: VirtualGridEntry, rowIndex: number) => void) | null = null;

    /** 分组列表当前在用的节点：rowIndex -> node */
    private _entryInUse: Map<number, Node> = new Map();

    /** 分组列表的对象池：按预制体 / 节点模板分开，标题行和 cell 不能混用 */
    private _entryPools: Map<Prefab | Node, Node[]> = new Map();

    private _entryStartIndex: number = -1;
    private _entryEndIndex: number = -1;

    /** 分组列表因为节点未激活而跳过的刷新 */
    private _pendingGroupRefresh: boolean = false;

    /** 标题行没有可用模板时只提示一次 */
    private _warnedHeaderTemplateMissing: boolean = false;

    // ─────────────────────────────────────────────────────────────────────────

    /**
     * `ScrollView` 是否已经就绪。
     *
     * `_scrollView` 只在 `onLoad` 里赋值，而节点未激活（`activeInHierarchy === false`）时
     * 引擎不会调用 `onLoad`；此时 `init()` 里 `scheduleOnce` 排下的回调仍然会执行，
     * 直接取 `this._scrollView.getScrollOffset()` 就会抛
     * "Cannot read properties of null (reading 'getScrollOffset')"。
     *
     * 所以所有用到 `_scrollView` 的入口都先过这里：未就绪就跳过本次刷新并提示一次，
     * 等节点激活（`onLoad` 跑完）后再正常刷新。
     */
    private isScrollViewReady(): boolean {
        if (
            this._scrollView?.isValid
            && this._content?.isValid
            && this._contentUITrans?.isValid
            && this._scrollView.view?.isValid
            && this._scrollView.view.getComponent(UITransform)
        ) {
            this._warnedScrollViewMissing = false;
            return true;
        }

        // 节点未激活时 onLoad 还没跑，_scrollView 为空属于正常情况，不刷警告：
        // 这次刷新会记到 _pendingRefresh，等激活后由 flushPendingRefresh 补做。
        // 只有「节点已经激活却依然取不到 ScrollView」才是真正的配置问题，需要提示。
        if (this.node?.activeInHierarchy && !this._warnedScrollViewMissing) {
            this._warnedScrollViewMissing = true;
            warn(`[VirtualGridList] ${this.node.name} 已激活但取不到 ScrollView（节点上没挂 ScrollView，或 view/content 未配置），本次刷新已跳过`);
        }
        return false;
    }

    /**
     * 补做因节点未激活而跳过的刷新。
     * `onLoad` 之后 `_scrollView` 才可用，所以这里放在 onLoad / onEnable 里调用。
     */
    private flushPendingRefresh(): void {
        if (this._grouped) {
            if (!this._pendingGroupRefresh || !this.isScrollViewReady()) {
                return;
            }

            this._pendingGroupRefresh = false;
            this._forceUpdate = true;
            this.updateGroupedLayout();
            return;
        }

        if (!this._pendingRefresh || !this.isScrollViewReady()) {
            return;
        }

        this._pendingRefresh = false;
        this._forceUpdate = true;
        this.updateLayout();
        this.applyPendingScrollToIndex();
    }

    // ─────────────────────────────────────────────────────────────────────────

    onLoad() {
        const scrollView = this.node.getComponent(ScrollView);
        const content = scrollView?.content ?? null;
        const view = scrollView?.view ?? null;
        const contentTrans = content?.getComponent(UITransform) ?? null;
        const viewTrans = view?.getComponent(UITransform) ?? null;

        if (!scrollView || !content || !view || !contentTrans || !viewTrans) {
            this._warnedScrollViewMissing = true;
            warn(`[VirtualGridList] ${this.node.name} 配置不完整，需要 ScrollView、view、content 及其 UITransform`);
            this._pendingRefresh = true;
            return;
        }

        this._scrollView = scrollView;
        this._content = content;
        this._contentUITrans = contentTrans;
        this._viewSize.set(viewTrans.width, viewTrans.height);

        this._contentUITrans.anchorX = 0;
        this._contentUITrans.anchorY = 1;

        // reset content to top-left after anchor change, prevent offset
        this._content.setPosition(0, 0, 0);

        this.node.on(ScrollView.EventType.SCROLLING, this.onScrolling, this);
        this.node.on(Node.EventType.TOUCH_END, this.onTouchEnd, this);
        this.node.on(Node.EventType.TOUCH_CANCEL, this.onTouchEnd, this);

        this.flushPendingRefresh();
    }

    onEnable() {
        // 节点被重新激活时，把之前跳过的刷新补上
        this.flushPendingRefresh();
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  公开接口
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * 初始化 / 重新初始化列表
     * 多次调用时会完整清空旧节点，保证数据与视图一致
     */
    public init(count: number, onUpdateItem: (item: Node, index: number) => void) {
        const version = ++this._initVersion;

        // 同一个列表实例在「普通 / 分组」模式之间切换时，先把另一套在用的节点回收掉
        this.exitGroupedMode();

        //隐藏节点会导致未onload就执行，故延迟一帧
        this.scheduleOnce(() => {
            if (version !== this._initVersion) return;
            this._dataCount = count;
            this._onUpdateItem = onUpdateItem;

            // ── 关键：先把所有在用节点全部回收，再重置状态 ──
            // 若不清空，旧节点会残留在 content 上，新数据只覆盖部分导致显示错乱
            this._recycleAllCells();

            this._startIndex = -1;
            this._endIndex = -1;
            this._lastOffset = -9999;  // 让 refresh 的微小偏移过滤失效，确保强制执行
            this._isAtTop = false;
            this._isAtBottom = false;
            this._forceUpdate = true;
            this._scrollView?.stopAutoScroll();
            this.updateLayout();

            // deferred forced refresh after layout
            this.scheduleOnce(() => {
                if (version !== this._initVersion) return;
                // 外层 updateLayout 已经刷新过可见 cell（_startIndex 已写入）时不再强制刷新，
                // 否则同一批 cell 会被重复回调 onUpdateItem，业务侧的 setData 会执行两次
                if (this._startIndex >= 0 && this.isScrollViewReady()) {
                    this.applyPendingScrollToIndex();
                    return;
                }

                this._forceUpdate = true;
                // 节点未激活时 ScrollView 还没 onLoad，先记下来，等激活后由 flushPendingRefresh 补做
                if (!this.isScrollViewReady()) {
                    this._pendingRefresh = true;
                    return;
                }
                this.refresh();
                // 布局（content 尺寸）这时候才写好，挂起的跳转要等这里才算得准
                this.applyPendingScrollToIndex();
            });

            // first init: ensure content aligns to top after all systems stabilize
            // 调用方请求过跳转（scrollToIndex）时不回最前，否则会把跳转覆盖掉
            if (this._firstInit) {
                this._firstInit = false;
                this.scheduleOnce(() => {
                    if (version !== this._initVersion) return;
                    if (this._requestedScrollIndex < 0) {
                        this.scrollToTop();
                    }
                }, 0.1);
            }
        }, 0)

    }

    /**
     * 初始化 / 重新初始化「分组列表」。
     *
     * 和 `init` 的区别：每一行可以单独指定预制体和高度，用来插分组标题
     * （电话簿 A/B/C 标题、俱乐部按角色分块等）。分组列表只支持纵向单列，
     * 列宽仍用 `cellWidth`，标题行高度由 `VirtualGridEntry.height` 指定。
     *
     * @param entries 行数据（数组顺序就是展示顺序）
     * @param onUpdateEntry 逐行回调：节点、行数据、行下标
     */
    public initEntries(
        entries: readonly VirtualGridEntry[],
        onUpdateEntry: (node: Node, entry: VirtualGridEntry, rowIndex: number) => void,
    ): void {
        const version = ++this._initVersion;
        // 从普通模式切过来时，把普通 cell 也回收掉
        this._recycleAllCells();
        this.recycleAllEntryCells();

        this._grouped = true;
        this._entries = [];
        this._entryOffsets = [];
        this._entryHeights = [];
        this._entryTotalHeight = 0;
        this._onUpdateEntry = onUpdateEntry;
        this._entryStartIndex = -1;
        this._entryEndIndex = -1;
        this._pendingGroupRefresh = false;
        this._forceUpdate = true;
        this._lastOffset = -9999;
        this._isAtTop = false;
        this._isAtBottom = false;

        // 和 init 一样延迟一帧：节点未激活时 ScrollView 还没 onLoad
        this.scheduleOnce(() => {
            if (version !== this._initVersion) return;
            this._entries = entries.slice();
            this.recycleAllEntryCells();
            this._entryStartIndex = -1;
            this._entryEndIndex = -1;
            this._lastOffset = -9999;
            this._forceUpdate = true;
            this._isAtTop = false;
            this._isAtBottom = false;
            this._scrollView?.stopAutoScroll();
            this.updateGroupedLayout();

            this.scheduleOnce(() => {
                if (version !== this._initVersion) return;
                if (!this.isScrollViewReady()) {
                    this._pendingGroupRefresh = true;
                    return;
                }
                // content 尺寸变化后 ScrollView 可能校正偏移；偏移没变时 refreshEntries 会自行跳过。
                if (this._entryStartIndex < 0) this._forceUpdate = true;
                this.refreshEntries();
            });
        }, 0);
    }

    public scrollToTop() {
        if (this._scrollView?.vertical) {
            this._scrollView.scrollToTop();
        } else if (this._scrollView) {
            this._scrollView.scrollToLeft();
        }
    }

    public stopAutoScroll()
    {
        this._scrollView?.stopAutoScroll();
    }

    /**
     * 跳转到指定索引：让那一项**居中**显示在可视区里。
     *
     * 打开界面要把列表对到当前选中项时用这个，**不用调用方自己去算 ScrollView 的偏移/百分比**：
     * 行列布局（一屏放几个、前后留白）只有列表自己知道。
     *
     * 时机也不用管：列表还没布局（比如刚 init，`_dataCount` 都还是 0）时先记下来，
     * 等 init 的那次延迟布局写完 content 尺寸后再滚；索引是否越界也是在那个时候才判，所以
     * 「先 init 再马上调本接口」这种最自然的写法是有效的。
     *
     * @param index 目标索引；负数或非数字时忽略
     */
    public scrollToIndex(index: number): void {
        const target = Math.floor(Number(index));
        if (!Number.isFinite(target) || target < 0) {
            this._pendingScrollIndex = -1;
            return;
        }

        // 分组列表按行偏移直接算，不走普通列表那套「第几行 * 固定行高」
        if (this._grouped) {
            this.scrollToEntry(target);
            return;
        }

        this._requestedScrollIndex = target;
        this._pendingScrollIndex = target;
        this.applyPendingScrollToIndex();
    }

    /**
     * 应用挂起的跳转。
     *
     * 三个前提都满足才真正滚：`ScrollView` 就绪、布局已经做过（`_startIndex >= 0`，此时 content 尺寸才是准的）、
     * 索引在当前数据范围内；否则继续挂着，等 init 的延迟布局回调再来。
     *
     * 定位口径：目标格子的中心对准可视区中心，再夹到可滚范围内——
     * 目标靠近队首/队尾时（居中所需的偏移超出可滚距离）只能贴到头，这是列表本身的边界。
     */
    private applyPendingScrollToIndex(): void {
        const index = this._pendingScrollIndex;
        if (index < 0 || !this.isScrollViewReady() || this._startIndex < 0) {
            return;
        }

        if (index >= this._dataCount) {
            this._pendingScrollIndex = -1;
            return;
        }

        this._pendingScrollIndex = -1;
        this._scrollView.stopAutoScroll();

        // 沿滚动轴的第几格：纵向是第几行、横向是第几列（和 _updateCellPosition 的 mainIdx 一致）
        const mainIndex = Math.floor(index / this._columnCount);

        // 可滚距离 = content 尺寸 − 一屏尺寸；这里在布局之后才取，不会拿到延迟写入前的旧值
        const maxOffset = this._scrollView.getMaxScrollOffset();
        if (this._scrollView.vertical) {
            if (maxOffset.y <= 0) {
                // 一屏就放得下，不用滚
                return;
            }

            const cellCenter = this._topPadding + mainIndex * this._cellHeight + this._cellHeight / 2;
            const offset = Math.min(maxOffset.y, Math.max(0, cellCenter - this._viewSize.y / 2));
            this._scrollView.scrollToPercentVertical(offset / maxOffset.y, 0, false);
        } else {
            if (maxOffset.x <= 0) {
                return;
            }

            const cellCenter = this._sidePadding + mainIndex * this._cellWidth + this._cellWidth / 2;
            const offset = Math.min(maxOffset.x, Math.max(0, cellCenter - this._viewSize.x / 2));
            this._scrollView.scrollToPercentHorizontal(offset / maxOffset.x, 0, false);
        }

        // 跳过去之后立刻把新范围里的格子建出来：程序化滚动不一定走 SCROLLING 回调
        this.refresh();
    }

    public updateLayout() {
        if (!this._contentUITrans) return;
        if (!this.isScrollViewReady()) return;

        if (this._grouped) {
            this.updateGroupedLayout();
            return;
        }

        // refresh viewSize: Widget may have changed viewport since onLoad
        const viewTrans = this._scrollView.view!.getComponent(UITransform)!;
        this._viewSize.set(viewTrans.width, viewTrans.height);

        const isVer = this._scrollView.vertical;

        if (isVer) {
            this._columnCount = Math.floor(this._viewSize.x / this._cellWidth) || 1;
            const rowCount = Math.ceil(this._dataCount / this._columnCount);
            const totalH = rowCount * this._cellHeight;
            const totalW = Math.min(this._dataCount, this._columnCount) * this._cellWidth;

            this._topPadding = (this.forceCenter && totalH < this._viewSize.y)
                ? (this._viewSize.y - totalH) / 2 : 0;
            this._sidePadding = (this._viewSize.x - totalW) / 2;

            this._offsetY = this._topPadding;
            this._offsetX = this._sidePadding;

            this._contentUITrans.height = Math.max(totalH + this._topPadding * 2, this._viewSize.y);
            this._contentUITrans.width = Math.max(totalW, this._viewSize.x);
        } else {
            this._columnCount = Math.floor(this._viewSize.y / this._cellHeight) || 1;
            const colCount = Math.ceil(this._dataCount / this._columnCount);
            const totalW = colCount * this._cellWidth;
            const totalH = Math.min(this._dataCount, this._columnCount) * this._cellHeight;

            this._sidePadding = (this.forceCenter && totalW < this._viewSize.x)
                ? (this._viewSize.x - totalW) / 2 : 0;
            this._topPadding = (this._viewSize.y - totalH) / 2;

            this._offsetX = this._sidePadding;
            this._offsetY = this._topPadding;

            this._contentUITrans.width = Math.max(totalW + this._sidePadding * 2, this._viewSize.x);
            this._contentUITrans.height = Math.max(totalH, this._viewSize.y);
        }

        this.refresh();
    }

    /**
     * 刷新指定索引的 cell 数据（不重建节点）
     * 仅当该 cell 当前可见时有效
     */
    public refreshItem(index: number) {
        if (this._grouped) {
            const node = this._entryInUse.get(index);
            if (node && this._onUpdateEntry) {
                this._onUpdateEntry(node, this._entries[index], index);
            }
            return;
        }

        const node = this._cellsInUse.get(index);
        if (node && this._onUpdateItem) {
            this._onUpdateItem(node, index);
        }
    }

    /**
     * 刷新所有当前可见的 cell 数据
     */
    public refreshAllVisible() {
        if (this._grouped) {
            if (!this._onUpdateEntry) return;
            this._entryInUse.forEach((node, index) => {
                if (index >= this._entryStartIndex && index <= this._entryEndIndex) {
                    this._onUpdateEntry!(node, this._entries[index], index);
                }
            });
            return;
        }

        if (!this._onUpdateItem) return;
        this._cellsInUse.forEach((node, index) => {
            if (index >= this._startIndex && index <= this._endIndex) {
                this._onUpdateItem!(node, index);
            }
        });
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  滚动 / 边界检测
    // ─────────────────────────────────────────────────────────────────────────

    private onScrolling() {
        this.checkBoundary();
        if (this._grouped) {
            this.refreshEntries();
            return;
        }
        this.refresh();
    }

    private onTouchEnd() {
        if (!this.isScrollViewReady()) return;

        const offset = this._scrollView.getScrollOffset();
        if (this._scrollView.vertical) {
            if (offset.y <= -this.pullRefreshThreshold) this.triggerPullRefresh();
        } else {
            if (offset.x >= this.pullRefreshThreshold) this.triggerPullRefresh();
        }
    }

    private triggerPullRefresh() {
        this.onReachTop && this.onReachTop();
    }

    private checkBoundary() {
        if (!this.isScrollViewReady()) return;

        const offset = this._scrollView.getScrollOffset();
        const maxOffset = this._scrollView.getMaxScrollOffset();

        const atTop = this._scrollView.vertical ? offset.y <= 1 : offset.x >= -1;
        if (atTop && !this._isAtTop) {
            this._isAtTop = true;
        } else if (!atTop) {
            this._isAtTop = false;
        }

        const atBottom = this._scrollView.vertical
            ? offset.y >= maxOffset.y - 1
            : offset.x <= -maxOffset.x + 1;
        if (atBottom && !this._isAtBottom) {
            this._isAtBottom = true;
            this.onReachBottom && this.onReachBottom();
        } else if (!atBottom) {
            this._isAtBottom = false;
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  核心刷新逻辑
    // ─────────────────────────────────────────────────────────────────────────

    public refresh() {
        if (!this._onUpdateItem) return;
        if (!this.isScrollViewReady()) return;

        const offset = this._scrollView.getScrollOffset();
        const currentOffset = this._scrollView.vertical ? offset.y : offset.x;

        // 微小抖动过滤：偏移变化 < 0.1 且非强制，直接跳过
        // 注意：_forceUpdate 在此处不做拦截，一定往下走
        if (!this._forceUpdate && Math.abs(currentOffset - this._lastOffset) < 0.1) return;
        this._lastOffset = currentOffset;

        // 计算当前应显示的索引范围
        let start: number;
        let end: number;

        if (this._scrollView.vertical) {
            const relativeY = Math.max(0, offset.y - this._topPadding);
            start = Math.floor(relativeY / this._cellHeight) * this._columnCount;
            end = start + (Math.ceil(this._viewSize.y / this._cellHeight) + 1) * this._columnCount;
        } else {
            const relativeX = Math.max(0, -offset.x - this._sidePadding);
            start = Math.floor(relativeX / this._cellWidth) * this._columnCount;
            end = start + (Math.ceil(this._viewSize.x / this._cellWidth) + 1) * this._columnCount;
        }

        start = Math.max(0, start);
        end = Math.min(this._dataCount - 1, end);

        // guard: when content shrinks, offset may exceed new bounds causing start > end
        if (start > end) {
            start = 0;
            end = Math.min(this._dataCount - 1, (Math.ceil(this._viewSize.y / this._cellHeight) + 1) * this._columnCount - 1);
        }

        const rangeChanged = (this._startIndex !== start || this._endIndex !== end);

        if (rangeChanged || this._forceUpdate) {
            // ── 关键修复：_forceUpdate 必须在进入 _updateVisibleItems「之前」清除 ──
            // 若在内部清除，则回弹触发的第二次 refresh 会因为 range 没变且 _forceUpdate=false
            // 而走进 else 分支，只更新位置不刷新数据
            const wasForced = this._forceUpdate;
            this._forceUpdate = false;

            this._startIndex = start;
            this._endIndex = end;
            this._updateVisibleItems(wasForced);
        } else {
            // range 没变（回弹微调）：只更新位置，不触发数据回调
            this._cellsInUse.forEach((node, index) => this._updateCellPosition(node, index));
        }
    }

    private _updateVisibleItems(forceDataRefresh: boolean = false) {
        const createAll = this.createMode === VirtualGridListCreateMode.CreateAll;
        // 全部创建模式保留每个索引对应的节点，滚动时不回收。
        if (!createAll) {
            this._cellsInUse.forEach((node, index) => {
                if (index < this._startIndex || index > this._endIndex || index >= this._dataCount) {
                    this._recycleCell(index, node);
                }
            });
        }

        // 首次补齐所有节点；之后滚动只处理可见范围。
        const populateAll = createAll && this._cellsInUse.size !== this._dataCount;
        for (let i = populateAll ? 0 : this._startIndex; i <= (populateAll ? this._dataCount - 1 : this._endIndex); i++) {
            if (i < 0 || i >= this._dataCount) continue;

            let node = this._cellsInUse.get(i);

            if (!node) {
                // 新进入视口：必须刷新数据
                node = this._getOrCreateCell();
                this._cellsInUse.set(i, node);
                this._updateCellPosition(node, i);
                this._onUpdateItem!(node, i);
            } else {
                // 已在视口内
                this._updateCellPosition(node, i);
                // 强制刷新时（如 init 后重建），已存在的节点也要刷新数据
                if (forceDataRefresh) {
                    this._onUpdateItem!(node, i);
                }
            }
        }

        // 3. 触发可见范围变化回调（仅传递完全在视口内的项，排除边缘预加载的部分）
        if (this.onVisibleRangeChanged && this._startIndex >= 0 && this._endIndex >= 0) {
            // 计算完全可见的数量（去掉边缘预加载的 +1）
            let fullyVisibleCount: number;
            // _updateVisibleItems 只从已做就绪校验的 refresh 进来；这里再兜一层
            if (this._scrollView?.vertical ?? true) {
                fullyVisibleCount = Math.ceil(this._viewSize.y / this._cellHeight) * this._columnCount;
            } else {
                fullyVisibleCount = Math.ceil(this._viewSize.x / this._cellWidth) * this._columnCount;
            }

            const actualEnd = Math.min(this._startIndex + fullyVisibleCount - 1, this._endIndex, this._dataCount - 1);

            const visibleIndices: number[] = [];
            for (let i = this._startIndex; i <= actualEnd; i++) {
                if (i >= 0 && i < this._dataCount) {
                    visibleIndices.push(i);
                }
            }
            this.onVisibleRangeChanged(this._startIndex, actualEnd, visibleIndices);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  Cell 位置计算
    // ─────────────────────────────────────────────────────────────────────────

    private _updateCellPosition(node: Node, index: number) {
        // 兜底：这条路径正常只从已就绪的 refresh / _updateVisibleItems 进来
        const isVer = this._scrollView ? this._scrollView.vertical : true;
        const mainIdx = Math.floor(index / this._columnCount);
        const subIdx = index % this._columnCount;

        let posX: number;
        let posY: number;

        if (isVer) {
            posX = this._sidePadding + subIdx * this._cellWidth + this._cellWidth / 2;
            posY = -(this._topPadding + mainIdx * this._cellHeight + this._cellHeight / 2);
        } else {
            posX = this._sidePadding + mainIdx * this._cellWidth + this._cellWidth / 2;
            posY = -(this._topPadding + subIdx * this._cellHeight + this._cellHeight / 2);
        }

        // 避免微小误差重复 setPosition
        const cur = node.position;
        if (Math.abs(cur.x - posX) > 0.1 || Math.abs(cur.y - posY) > 0.1) {
            node.setPosition(posX, posY, 0);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  分组列表（initEntries）：支持每行不同高度 / 预制体，用来插分组标题
    // ─────────────────────────────────────────────────────────────────────────

    /** 退出分组模式：回收在用的分组节点，清空分组数据（普通 init 会调用） */
    private exitGroupedMode(): void {
        if (!this._grouped) {
            return;
        }

        this.recycleAllEntryCells();
        this._grouped = false;
        this._entries = [];
        this._entryOffsets = [];
        this._entryHeights = [];
        this._entryTotalHeight = 0;
        this._onUpdateEntry = null;
        this._pendingGroupRefresh = false;
        this._entryStartIndex = -1;
        this._entryEndIndex = -1;
    }

    /** 重新计算分组布局（行偏移、content 尺寸）并刷新一次 */
    private updateGroupedLayout(): void {
        if (!this.isScrollViewReady()) {
            return;
        }

        if (!this._scrollView.vertical) {
            warn('[VirtualGridList] initEntries 只支持纵向列表，当前 ScrollView 是横向的');
            return;
        }

        const viewTrans = this._scrollView.view!.getComponent(UITransform)!;
        this._viewSize.set(viewTrans.width, viewTrans.height);
        this._columnCount = 1;

        this._entryOffsets.length = 0;
        this._entryHeights.length = 0;
        let total = 0;
        for (const entry of this._entries) {
            const height = this.getEntryHeight(entry);
            this._entryOffsets.push(total);
            this._entryHeights.push(height);
            total += height;
        }
        this._entryTotalHeight = total;

        this._topPadding = (this.forceCenter && total < this._viewSize.y)
            ? (this._viewSize.y - total) / 2 : 0;
        this._sidePadding = (this._viewSize.x - this._cellWidth) / 2;

        this._contentUITrans.width = Math.max(this._cellWidth, this._viewSize.x);
        this._contentUITrans.height = Math.max(total + this._topPadding * 2, this._viewSize.y);

        this.refreshEntries();
    }

    /** 分组列表刷新：按滚动偏移找出可见行，回收 / 创建 / 更新节点 */
    private refreshEntries(): void {
        if (!this._grouped || !this._onUpdateEntry || !this.isScrollViewReady()) {
            return;
        }

        const offset = this._scrollView.getScrollOffset();
        const currentOffset = offset.y;
        if (!this._forceUpdate && Math.abs(currentOffset - this._lastOffset) < 0.1) {
            return;
        }
        this._lastOffset = currentOffset;

        if (this._entries.length === 0) {
            this.recycleAllEntryCells();
            this._entryStartIndex = -1;
            this._entryEndIndex = -1;
            this._forceUpdate = false;
            return;
        }

        const relativeY = Math.max(0, currentOffset - this._topPadding);
        const startIndex = Math.max(0, this.findEntryIndexAt(relativeY));
        const endIndex = Math.min(
            this._entries.length - 1,
            this.findEntryIndexAt(relativeY + this._viewSize.y) + 1,
        );

        const wasForced = this._forceUpdate;
        this._forceUpdate = false;
        this._entryStartIndex = startIndex;
        this._entryEndIndex = endIndex;

        const createAll = this.createMode === VirtualGridListCreateMode.CreateAll;
        if (!createAll) {
            this._entryInUse.forEach((node, index) => {
                if (index < startIndex || index > endIndex || index >= this._entries.length) {
                    this.recycleEntry(index, node);
                }
            });
        }

        // 首次补齐所有行；之后滚动只处理可见范围。
        const populateAll = createAll && this._entryInUse.size !== this._entries.length;
        for (let i = populateAll ? 0 : startIndex; i <= (populateAll ? this._entries.length - 1 : endIndex); i++) {
            if (i < 0 || i >= this._entries.length) continue;

            let node = this._entryInUse.get(i);
            if (!node) {
                node = this.getOrCreateEntryCell(this._entries[i]);
                this._entryInUse.set(i, node);
                this.updateEntryPosition(node, i);
                this._onUpdateEntry(node, this._entries[i], i);
                continue;
            }

            this.updateEntryPosition(node, i);
            if (wasForced) {
                this._onUpdateEntry(node, this._entries[i], i);
            }
        }
    }

    /** 二分查找 y 所在的行下标（最大的且 top <= y） */
    private findEntryIndexAt(y: number): number {
        const offsets = this._entryOffsets;
        if (offsets.length === 0) {
            return 0;
        }
        if (y <= 0) {
            return 0;
        }
        if (y >= this._entryTotalHeight) {
            return offsets.length - 1;
        }

        let low = 0;
        let high = offsets.length - 1;
        while (low <= high) {
            const mid = (low + high) >> 1;
            if (offsets[mid] <= y) {
                low = mid + 1;
            } else {
                high = mid - 1;
            }
        }
        return Math.max(0, high);
    }

    private updateEntryPosition(node: Node, index: number): void {
        const height = this._entryHeights[index] ?? this._cellHeight;
        const trans = node.getComponent(UITransform);
        // 按节点自身锚点摆位：标题模板常是左锚点，要贴着列表左边，而不是按中心点居中
        const anchorX = trans?.anchorX ?? 0.5;
        const anchorY = trans?.anchorY ?? 0.5;
        const posX = this._sidePadding + this._cellWidth * anchorX;
        const posY = -(this._topPadding + this._entryOffsets[index] + height * (1 - anchorY));

        const cur = node.position;
        if (Math.abs(cur.x - posX) > 0.1 || Math.abs(cur.y - posY) > 0.1) {
            node.setPosition(posX, posY, 0);
        }
    }

    private getOrCreateEntryCell(entry: VirtualGridEntry): Node {
        const source = this.getEntrySource(entry);
        const pool = this._entryPools.get(source);
        let node = pool?.pop();
        if (!node) {
            node = source instanceof Node ? instantiate(source) : instantiate(source);
            this._content.addChild(node);
        }

        node.active = true;
        return node;
    }

    private recycleEntry(index: number, node: Node): void {
        node.active = false;

        const entry = this._entries[index];
        const source = entry ? this.getEntrySource(entry) : this.cellPrefab;
        const pool = this._entryPools.get(source) ?? [];
        pool.push(node);
        this._entryPools.set(source, pool);

        this._entryInUse.delete(index);
    }

    /** 这一行的高度：优先 entry.height，其次标题行 headerHeight / 普通行 cellHeight */
    private getEntryHeight(entry: VirtualGridEntry): number {
        const fallback = entry.kind === 'header' ? this.headerHeight : this._cellHeight;
        return Math.max(1, Number(entry.height) || fallback);
    }

    /** 这一行的节点来源：prefab > 行 template > header 的组件模板 > cellPrefab */
    private getEntrySource(entry: VirtualGridEntry): Prefab | Node {
        const template = entry.template ?? (entry.kind === 'header' ? this.headerTemplate : null);
        if (!entry.prefab && !template && entry.kind === 'header' && !this._warnedHeaderTemplateMissing) {
            this._warnedHeaderTemplateMissing = true;
            warn('[VirtualGridList] 标题行没有模板：请给组件配置 headerTemplate，或在 entry.template 里传节点');
        }
        return entry.prefab ?? template ?? this.cellPrefab;
    }

    private recycleAllEntryCells(): void {
        const entries = Array.from(this._entryInUse.entries());
        for (const [index, node] of entries) {
            this.recycleEntry(index, node);
        }
        this._entryInUse.clear();
    }

    /** 分组列表的居中跳转（行高不固定，按该行的偏移算） */
    private scrollToEntry(index: number): void {
        if (!this.isScrollViewReady() || index >= this._entries.length) {
            return;
        }

        const maxOffset = this._scrollView.getMaxScrollOffset();
        if (maxOffset.y <= 0) {
            return;
        }

        const height = this._entryHeights[index] ?? this._cellHeight;
        const center = this._topPadding + this._entryOffsets[index] + height / 2;
        const offset = Math.min(maxOffset.y, Math.max(0, center - this._viewSize.y / 2));
        this._scrollView.scrollToPercentVertical(offset / maxOffset.y, 0, false);
        this.refreshEntries();
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  Cell 对象池管理
    // ─────────────────────────────────────────────────────────────────────────

    private _getOrCreateCell(): Node {
        let node = this._cellPool.pop();
        if (!node) {
            node = instantiate(this.cellPrefab);
            this._content.addChild(node);
        }
        node.active = true;
        return node;
    }

    private _recycleCell(index: number, node: Node) {
        node.active = false;
        this._cellPool.push(node);
        this._cellsInUse.delete(index);
    }

    /**
     * 将所有正在使用的 cell 全部回收进对象池
     * init 时调用，确保旧数据节点不残留
     */
    private _recycleAllCells() {
        // Use Array.from to safely iterate while deleting entries
        const entries = Array.from(this._cellsInUse.entries());
        for (const [index, node] of entries) {
            this._recycleCell(index, node);
        }
        this._cellsInUse.clear();
    }
}
