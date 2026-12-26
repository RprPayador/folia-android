import type { CommandPaletteCommand, CommandPaletteContext } from './types';

// src/components/command-palette/availableCommandsReader.ts
// 轻量的可用命令读取器：切断 executeModeSurface 对 commandRegistry 的静态反向导入。
// commandRegistry 在初始化时绑定实时求值实现，不在模块级缓存任何结果。

export type AvailableCommandsReader = (context?: CommandPaletteContext) => CommandPaletteCommand[];

let availableCommandsReader: AvailableCommandsReader = () => [];

/** 由 commandRegistry 绑定实时可用命令查询函数。 */
export const registerAvailableCommandsReader = (reader: AvailableCommandsReader): void => {
    availableCommandsReader = reader;
};

/** 按当前上下文实时获取可用命令列表。 */
export const readAvailableCommandPaletteCommands = (
    context?: CommandPaletteContext,
): CommandPaletteCommand[] => availableCommandsReader(context);
