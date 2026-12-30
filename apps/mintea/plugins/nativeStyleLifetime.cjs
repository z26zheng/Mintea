// CSS interop subscribes during render, then clears the subscriptions in
// an unmount effect. React Activity also runs that cleanup while hiding a
// mounted form. On reveal, refresh only the styles that were disconnected.
// Keep the existing cleanup on both hide and unmount.
module.exports = function nativeStyleLifetime({ template }) {
  return {
    name: 'mintea-native-style-lifetime',
    visitor: {
      Program(program) {
        const hooks = [];
        program.traverse({
          MemberExpression(path) {
            if (path.matchesPattern('react_1.useEffect')) hooks.push(path);
          },
        });
        const hook = hooks[0];
        const call = hook?.findParent(path => path.isCallExpression());
        const setup = call?.get('arguments.0.body');
        const cleanup = setup?.get('body.0.argument.body');
        if (hooks.length !== 1 || hook.getFunctionParent()?.node.id?.name !== 'interop' ||
            !cleanup?.isBlockStatement() || !hook.scope.hasBinding('sharedState') ||
            !cleanup.getSource().includes('cleanupEffect)(state.declarationTracking.effect)') ||
            !cleanup.getSource().includes('cleanupEffect)(state.styleTracking.effect)')) {
          throw program.buildCodeFrameError('Review the NativeWind style cleanup after upgrading CSS interop.');
        }

        // React reconnects layout effects before paint. Keep the pending
        // work on this view, never in a process-wide list of hidden forms.
        hook.node.property.name = 'useLayoutEffect';
        cleanup.unshiftContainer('body', template.statements.ast`
          sharedState.minteaDetachedStyles = [];
          for (const state of states) {
            for (const { effect } of [state.declarationTracking, state.styleTracking]) {
              if (effect.dependencies.size) sharedState.minteaDetachedStyles.push(effect);
            }
          }
        `);
        setup.unshiftContainer('body', template.statement.ast`
          if (sharedState.minteaDetachedStyles) {
            const detached = sharedState.minteaDetachedStyles;
            sharedState.minteaDetachedStyles = undefined;
            for (const effect of detached) effect.run();
          }
        `);
      },
    },
  };
};
