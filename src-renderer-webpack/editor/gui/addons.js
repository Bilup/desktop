import SettingsStore from 'scratch-gui/src/addons/settings-store-singleton';
import AddonChannels from 'scratch-gui/src/addons/channels';
import CustomPlugins from 'scratch-gui/src/addons/custom-plugins';
import runAddons from 'scratch-gui/src/addons/entry.js';

AddonChannels.reloadChannel.addEventListener('message', () => {
  location.reload();
});

AddonChannels.changeChannel.addEventListener('message', async e => {
  // 与网页端 render-interface.jsx 一致：设置页可能新增/删除了自定义插件，
  // 先同步登记处，再按设置页发来的 store 更新，否则 setStore 会把新插件当成
  // 未知 addon 忽略掉（表现为导入/删除自定义插件后编辑器要手动刷新才生效）。
  await CustomPlugins.refreshFromDB();
  SettingsStore.setStoreWithVersionCheck(e.data);
});

runAddons();
