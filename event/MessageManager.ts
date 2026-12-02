import { LogColor, Logger } from "../log/Logger";

/**
 * Local message bus for app/game events and server push dispatch.
 */
export type MessageHandler = (this: any, type: string, message: any) => void;

/** 服务端推送的协议号（主协议 / 子协议），只用于日志展示。 */
export interface MessageProtocol {
    main?: number;
    sub?: number;
    /** 路由名模式的服务端推送名（如 dz002_gameStart），只用于日志。 */
    pushName?: string;
    /** 不展示这个推送到日志 */
    noShow?: boolean;
}

interface MessageListenerEntry {
    handler: MessageHandler;
    owner?: object;
}

export class MessageManager {
    private static instance: MessageManager | null = null;
    private listeners: Map<string, MessageListenerEntry[]> = new Map();

    private constructor() { }

    public static getInstance(): MessageManager {
        if (!MessageManager.instance) {
            MessageManager.instance = new MessageManager();
        }
        return MessageManager.instance;
    }

    public on(messageType: string, handler: MessageHandler, owner?: object): () => void {
        if (!this.listeners.has(messageType)) {
            this.listeners.set(messageType, []);
        }

        const entries = this.listeners.get(messageType)!;
        const exists = entries.some((entry) => entry.handler === handler && entry.owner === owner);
        if (!exists) {
            entries.push({ handler, owner });
        }

        return () => this.off(messageType, handler, owner);
    }

    public once(messageType: string, handler: MessageHandler, owner?: object): () => void {
        const onceHandler: MessageHandler = function (this: any, type: string, message: any) {
            off();
            handler.call(this, type, message);
        };
        const off = this.on(messageType, onceHandler, owner);
        return off;
    }

    public off(messageType: string, handler?: MessageHandler, owner?: object): void {
        const entries = this.listeners.get(messageType);
        if (!entries) {
            return;
        }

        const nextEntries = entries.filter((entry) => {
            if (handler && entry.handler !== handler) {
                return true;
            }
            if (owner && entry.owner !== owner) {
                return true;
            }
            return false;
        });

        if (nextEntries.length === 0) {
            this.listeners.delete(messageType);
        } else {
            this.listeners.set(messageType, nextEntries);
        }
    }

    public removeAllListeners(messageType: string): void {
        if (this.listeners.has(messageType)) {
            this.listeners.delete(messageType);
            Logger.log(`remove all message listeners: ${messageType}`);
        }
    }

    /**
     * 派发消息。
     *
     * @param messageType 消息类型
     * @param message 消息数据
     * @param protocol 协议号（服务端推送才有）：主协议 / 子协议，只用于日志
     */
    public dispatchMessage(messageType: string, message: any = null, protocol?: MessageProtocol): void {
        const entries = this.listeners.get(messageType);

        // 是否打印这个推送到控制台
        if(!protocol?.noShow){
            // Logger.netLog("[事件消息]", messageType, message);
            // 日志前缀：协议号模式打主/子协议号，路由名模式打服务端推送名，都没有就不打
            const protocolText = protocol && protocol.main != null && protocol.sub != null
                ? `${protocol.main}/${protocol.sub} `
                : (protocol?.pushName ? `${protocol.pushName} ` : '');
            Logger.netLogWithColor(LogColor.Green, `[事件消息] ${protocolText}${messageType}`, ...(message == null ? [] : [JSON.stringify(message)]));
        }

        if (entries && entries.length > 0) {
            entries.slice().forEach((entry) => {
                try {
                    entry.handler.call(entry.owner ?? null, messageType, message);
                } catch (e) {
                    const ownerName = entry.owner?.constructor?.name || "anonymous";
                    console.error(`message listener ${ownerName} failed:`, e);
                }
            });
        }
    }

    public getListenerCount(messageType: string): number {
        const entries = this.listeners.get(messageType);
        return entries ? entries.length : 0;
    }

    /** 删除指定 owner 注册的所有监听 */
    public removeByOwner(owner: object): void {
        if (!owner) return;
        this.listeners.forEach((entries, type) => {
            const remaining = entries.filter(entry => entry.owner !== owner);
            if (remaining.length === 0) {
                this.listeners.delete(type);
            } else {
                this.listeners.set(type, remaining);
            }
        });
    }
}

export const message = MessageManager.getInstance();
