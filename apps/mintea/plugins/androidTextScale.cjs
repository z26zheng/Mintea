// Android can change the size of the glyphs while a React commit still
// reuses the paragraph's old Yoga box. RN 0.86 already measures paragraphs
// with fontSizeMultiplier, but omits it from the JS view config. Make that
// same scale part of the prop diff so existing labels get measured again.
// Android applies the OS scale itself. Never multiply sizes or remount a form.
module.exports = function androidTextScale({ template, types: t }) {
  return {
    name: 'mintea-android-text-scale',
    visitor: {
      Program(program, state) {
        const incompatible = () => program.buildCodeFrameError(
          'Review the Android text measurement fix after upgrading React Native.'
        );
        if (state.filename.endsWith('TextNativeComponent.js')) {
          const config = program.scope.getBinding('textViewConfig')?.path;
          const attributes = [];
          config?.traverse({
            ObjectProperty(path) {
              if (path.node.key.name === 'validAttributes') attributes.push(path.get('value'));
            },
          });
          const [object] = attributes;
          if (attributes.length !== 1 || !object.isObjectExpression() ||
              !object.node.properties.some(p => p.key?.name === 'allowFontScaling') ||
              object.node.properties.some(p => p.key?.name === 'fontSizeMultiplier')) throw incompatible();
          object.pushContainer('properties', t.objectProperty(t.identifier('fontSizeMultiplier'), t.booleanLiteral(true)));
          return;
        }

        const component = program.scope.getBinding('TextImpl')?.path;
        const ancestor = [];
        const scaling = [];
        component?.traverse({
          VariableDeclarator(path) {
            if (path.node.id.name === 'hasTextAncestor') ancestor.push(path.parentPath);
          },
          AssignmentExpression(path) {
            if (path.get('left').matchesPattern('processedProps.allowFontScaling')) scaling.push(path.parentPath);
          },
        });
        if (ancestor.length !== 1 || scaling.length !== 1 ||
            !ancestor[0].isVariableDeclaration() || !scaling[0].isExpressionStatement() ||
            !ancestor[0].parentPath.isBlockStatement() || ancestor[0].parent !== scaling[0].parent ||
            ancestor[0].key >= scaling[0].key || !ancestor[0].scope.hasBinding('React')) throw incompatible();

        // Observe only the scale. Keyboard and window events with the same
        // scale must not rerender every label. Nested text inherits its parent.
        program.pushContainer('body', template.statements.ast`
          function minteaTextScale() {
            return require('../Utilities/Dimensions').default.get('window').fontScale;
          }
          function minteaWatchTextScale(refresh) {
            const event = require('../Utilities/Dimensions').default.addEventListener('change', refresh);
            return () => event.remove();
          }
          function minteaNestedText() { return () => {}; }
        `);
        ancestor[0].insertAfter(template.statement.ast`
          const minteaMultiplier = React.useSyncExternalStore(
            hasTextAncestor ? minteaNestedText : minteaWatchTextScale, minteaTextScale
          );
        `);
        scaling[0].insertAfter(template.statement.ast`
          processedProps.fontSizeMultiplier = minteaMultiplier;
        `);
      },
    },
  };
};
