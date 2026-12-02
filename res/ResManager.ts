import { Asset, AssetManager, assetManager, ImageAsset, Prefab, Rect, resources, SpriteFrame, Texture2D } from "cc";

type AssetType<T extends Asset> = new (...args: any[]) => T;

export interface PrefabLoadResult {
    success: boolean;
    prefab?: Prefab;
    error?: string;
}

export class ResManager {
    private readonly prefabCache: Map<string, Prefab> = new Map();
    private readonly loadingPrefabMap: Map<string, Promise<PrefabLoadResult>> = new Map();
    /**
     * 仅供 loadSpriteFrameFromBundle 合并进行中的图片请求。
     * 同一页面的多个节点也可能使用同一张图，不要求存在多个页面实例。
     * 请求结束即移除，不额外持有已加载图片，也不改变旧接口的缓存与释放规则。
     */
    private readonly loadingSpriteFrameMap: Map<string, Promise<SpriteFrame>> = new Map();

    public getBundle(bundleName: string): AssetManager.Bundle | null {
        return assetManager.getBundle(bundleName);
    }

    public loadBundle(bundleName: string, options?: Record<string, any>): Promise<AssetManager.Bundle> {
        return new Promise((resolve, reject) => {
            assetManager.loadBundle(bundleName, options || {}, (err, bundle) => {
                if (err || !bundle) {
                    reject(err || new Error(`Bundle load failed: ${bundleName}`));
                    return;
                }

                resolve(bundle);
            });
        });
    }

    public async ensureBundle(bundleName: string, options?: Record<string, any>): Promise<AssetManager.Bundle> {
        return this.getBundle(bundleName) || await this.loadBundle(bundleName, options);
    }

    public releaseBundle(bundleName: string, releaseAssets: boolean = true): boolean {
        const bundle = this.getBundle(bundleName);
        if (!bundle) {
            return false;
        }

        if (releaseAssets) {
            bundle.releaseAll();
        }

        assetManager.removeBundle(bundle);
        return true;
    }

    public loadFromBundle<T extends Asset>(bundleName: string, path: string, type?: AssetType<T>): Promise<T> {
        return new Promise((resolve, reject) => {
            const bundle = this.getBundle(bundleName);
            if (!bundle) {
                reject(new Error(`Bundle not loaded: ${bundleName}`));
                return;
            }

            const onComplete = (err: Error | null, asset: T) => {
                if (err || !asset) {
                    reject(err || new Error(`Asset load failed: ${bundleName}/${path}`));
                    return;
                }

                resolve(asset);
            };

            if (type) {
                bundle.load(path, type, onComplete);
            } else {
                bundle.load(path, onComplete);
            }
        });
    }

    /**
     * 动态加载 bundle 内的图片 SpriteFrame，并合并相同图片正在进行的请求。
     *
     * - 自动通过 ensureBundle 准备 bundle，再复用 loadFromBundle 读取图片；不改变这两个旧方法。
     * - 相同 bundle + 图片路径共享一个 Promise 和返回的 SpriteFrame，避免多个节点重复发起加载。
     * - 只合并进行中的请求；完成后由引擎原有资源缓存管理图片，本方法不额外 addRef、释放或销毁资源。
     * - 加载失败会 reject，并清除进行中记录，调用者可以 catch 后按业务需要重试。
     * - 只负责取图片，不查找节点、不设置 Sprite。调用者仍须检查节点有效性、界面是否关闭及请求是否过期。
     *
     * @param bundleName 资源所在 bundle 的名称。
     * @param assetPath 相对 bundle 的图片路径，不含 .png/.jpg 等扩展名；
     *                  可省略末尾 /spriteFrame，两种写法会合并为同一请求。
     *                  此接口用于导入图片的 SpriteFrame，不用于图集内部帧或网络图片。
     * @returns 可供多个 Sprite 共用的图片资源；不要因某个节点关闭而直接销毁这份共用图片。
     *
     * @example
     * const frame = await app.res.loadSpriteFrameFromBundle(
     *     "components", "userProfile/texture/bg_PlayerSystem_01",
     * );
     * // 确认当前页面仍需这张图、目标 Sprite 仍有效后，再设置 sprite.spriteFrame = frame。
     */
    public loadSpriteFrameFromBundle(bundleName: string, assetPath: string): Promise<SpriteFrame> {
        const spriteFramePath = assetPath.endsWith("/spriteFrame") ? assetPath : `${assetPath}/spriteFrame`;
        const keyName = `${bundleName}:${spriteFramePath}`;
        const loadingPromise = this.loadingSpriteFrameMap.get(keyName);
        if (loadingPromise) {
            return loadingPromise;
        }

        // 合并范围包含 bundle 准备阶段：即使图片还未开始读取，后续相同请求也复用这份任务。
        // 使用 then 的成功/失败两个分支清理，兼容现有编译目标，失败记录不能阻止后续重试。
        const loadTask = this.ensureBundle(bundleName)
            .then(() => this.loadFromBundle<SpriteFrame>(bundleName, spriteFramePath, SpriteFrame))
            .then((frame) => {
                this.loadingSpriteFrameMap.delete(keyName);
                return frame;
            }, (error) => {
                this.loadingSpriteFrameMap.delete(keyName);
                throw error;
            });
        this.loadingSpriteFrameMap.set(keyName, loadTask);
        return loadTask;
    }

    public loadResources<T extends Asset>(path: string, type?: AssetType<T>): Promise<T> {
        return new Promise((resolve, reject) => {
            const onComplete = (err: Error | null, asset: T) => {
                if (err || !asset) {
                    reject(err || new Error(`Resource load failed: ${path}`));
                    return;
                }

                resolve(asset);
            };

            if (type) {
                resources.load(path, type, onComplete);
            } else {
                resources.load(path, onComplete);
            }
        });
    }

    public loadRemote<T extends Asset>(url: string, options?: Record<string, any>): Promise<T> {
        return new Promise((resolve, reject) => {
            assetManager.loadRemote<T>(url, options || {}, (err, asset) => {
                if (err || !asset) {
                    reject(err || new Error(`Remote asset load failed: ${url}`));
                    return;
                }

                resolve(asset);
            });
        });
    }

    public loadResourcesImageAsync(url: string): Promise<SpriteFrame> {
        return new Promise((resolve, reject) => {
            resources.load(url, ImageAsset, (err, imageAsset) => {
                if (err || !imageAsset) {
                    console.log("url", url);
                    console.error("resources image load failed:", err);
                    reject(err || new Error(`Resources image load failed: ${url}`));
                    return;
                }

                resolve(this.createSpriteFrame(imageAsset));
            });
        });
    }

    public loadRemoteImageAsync(url: string): Promise<SpriteFrame | null> {
        return new Promise((resolve) => {
            try {
                assetManager.loadRemote<ImageAsset>(url, { ext: ".png" }, (err, imageAsset) => {
                    if (err || !imageAsset) {
                        console.warn("remote image load failed:", err, url);
                        resolve(null);
                        return;
                    }

                    const spriteFrame = this.createSpriteFrame(imageAsset);
                    const texture = spriteFrame.texture as Texture2D;
                    spriteFrame.rect = new Rect(0, 0, texture.width, texture.height);
                    resolve(spriteFrame);
                });
            } catch (err) {
                console.warn("remote image load failed:", err, url);
                resolve(null);
            }
        });
    }

    public loadCardSpriteFramePromise(path: string): Promise<SpriteFrame> {
        return this.loadFromBundle<SpriteFrame>("resources", `card/${path}/spriteFrame`, SpriteFrame);
    }

    public async loadPrefabFromBundle(bundleName: string, prefabPath: string): Promise<PrefabLoadResult> {
        const keyName = this.getPrefabCacheKey(bundleName, prefabPath);
        const cachedPrefab = this.prefabCache.get(keyName);
        if (cachedPrefab?.isValid) {
            return {
                success: true,
                prefab: cachedPrefab,
            };
        }
        if (cachedPrefab) {
            this.prefabCache.delete(keyName);
        }

        const loadingPromise = this.loadingPrefabMap.get(keyName);
        if (loadingPromise) {
            return await loadingPromise;
        }

        const loadTask = this.loadPrefabFromBundleInternal(bundleName, prefabPath, keyName);
        this.loadingPrefabMap.set(keyName, loadTask);

        const result = await loadTask;
        this.loadingPrefabMap.delete(keyName);
        return result;
    }

    public getCachedPrefabFromBundle(bundleName: string, prefabPath: string): Prefab | null {
        const keyName = this.getPrefabCacheKey(bundleName, prefabPath);
        const prefab = this.prefabCache.get(keyName);
        if (prefab?.isValid) {
            return prefab;
        }
        if (prefab) {
            this.prefabCache.delete(keyName);
        }
        return null;
    }

    public async preloadPrefabFromBundle(bundleName: string, prefabPath: string): Promise<boolean> {
        try {
            await this.ensureBundle(bundleName, { cacheable: true });
            const result = await this.loadPrefabFromBundle(bundleName, prefabPath);
            return result.success;
        } catch (error) {
            console.warn(`Prefab preload failed: ${bundleName}/${prefabPath}`, error);
            return false;
        }
    }

    public clearPrefabCache(prefabPath: string, bundleName?: string): void {
        if (bundleName) {
            this.prefabCache.delete(this.getPrefabCacheKey(bundleName, prefabPath));
            return;
        }

        const keys: string[] = [];
        this.prefabCache.forEach((_prefab, key) => keys.push(key));
        for (const key of keys) {
            if (key.endsWith(prefabPath)) {
                this.prefabCache.delete(key);
            }
        }
    }

    public clearAllPrefabCache(): void {
        this.prefabCache.clear();
        this.loadingPrefabMap.clear();
    }

    private loadPrefabFromBundleInternal(bundleName: string, prefabPath: string, keyName: string): Promise<PrefabLoadResult> {
        return new Promise((resolve) => {
            const bundle = this.getBundle(bundleName);
            if (!bundle) {
                resolve({
                    success: false,
                    error: `Bundle not loaded: ${bundleName}`,
                });
                return;
            }

            bundle.load<Prefab>(prefabPath, (err, prefab) => {
                if (err || !prefab) {
                    resolve({
                        success: false,
                        error: `Prefab load failed: ${keyName}, error: ${err?.message || "unknown"}`,
                    });
                    return;
                }

                this.prefabCache.set(keyName, prefab);
                resolve({
                    success: true,
                    prefab,
                });
            });
        });
    }

    private createSpriteFrame(imageAsset: ImageAsset): SpriteFrame {
        const texture = new Texture2D();
        texture.image = imageAsset;

        const spriteFrame = new SpriteFrame();
        spriteFrame.texture = texture;
        return spriteFrame;
    }

    private getPrefabCacheKey(bundleName: string, prefabPath: string): string {
        return `${bundleName}/${prefabPath}`;
    }
}
