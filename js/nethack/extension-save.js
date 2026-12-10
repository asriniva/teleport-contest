import { installNativeTypes } from './extension-types.js';
import { installPendingTransfer, readPendingTransfer } from './extension-travel.js';
import { sameModule } from './livesnap-import.js';
import { installMapDescriptions, mapDescriptionExtension, readMapDescriptions } from './map-descriptions.js';

export function attachExtensionSave(env) {
    const fs = env.filesystem;
    let restoring;

    // Mirror the uncompressed save's directory outside the native save listing.
    function metadataPath(path) {
        const {parentPath, name} = fs.FS.analyzePath(path);
        return '/nethack/.phase2-saves' + parentPath + '/' + name + '.json';
    }

    env.captureSavedExtensions = () => {
        const state = env.extensions?.exportState();
        if (!state) return;
        const levels = [];
        const last = env.resolve('maxledgerno')();
        for (let ledger = 1; ledger <= last; ledger++) {
            const levelId = 'level:' + ledger;
            const data = readMapDescriptions(env, levelId);
            if (data) levels.push({levelId, extensions:{[mapDescriptionExtension]:data}});
        }
        const frozen = Array.from(env.livesnapLevels ?? [], ([id, part]) =>
            part instanceof Error ? [id, null, part.message] : [id, part]);
        return {modules:env.extensions.enabledConfig(), state, levels,
            ...(frozen.length && {frozen, queues:[...env.livesnapQueues]}),
            ...(env.departedStashes?.size && {stashes:[...env.departedStashes]}),
            ...(env.pendingExtensionTransfer && {transfer:readPendingTransfer(env)})};
    };

    env.commitSavedExtensions = (path, payload) => {
        const metadata = metadataPath(path);
        if (payload) {
            fs.mkdirTree(metadata.slice(0, metadata.lastIndexOf('/')));
            fs.writeFile(metadata, JSON.stringify(payload));
        } else if (fs.FS.analyzePath(metadata).exists) {
            fs.unlink(metadata);
        }
    };

    env.prepareSavedExtensions = path => {
        const metadata = metadataPath(path);
        restoring = undefined;
        env.savedExtensionState = undefined;
        const catalogue = env.extensions;
        if (!fs.FS.analyzePath(metadata).exists) {
            catalogue?.selectFromMenu([]);
            return;
        }
        const saved = JSON.parse(fs.readFile(metadata, {encoding:'utf8'}));
        catalogue.selectFromMenu(saved.modules.map(module => module.id));
        const selected = catalogue.enabledConfig();
        if (selected.length !== saved.modules.length || !saved.modules.every((module,i) => sameModule(selected[i],module)))
            throw TypeError('Missing, reordered or changed module in native save');
        env.prepareExtensions();
        installNativeTypes(env);
        catalogue.restoreState(saved.state);
        env.savedExtensionState = saved.state;
        restoring = saved;
    };

    env.finishSavedExtensions = () => {
        if (!restoring) return;
        installMapDescriptions(env, restoring.levels);
        if (restoring.frozen) {
            env.livesnapLevels = new Map(restoring.frozen.map(([id, part, error]) => [id, part ?? new Error(error)]));
            env.livesnapQueues = new Map(restoring.queues);
        }
        if (restoring.stashes) env.departedStashes = new Map(restoring.stashes);
        if (restoring.transfer) installPendingTransfer(env, restoring.transfer);
        env.restoreReflections?.();
        restoring = undefined;
    };
}
