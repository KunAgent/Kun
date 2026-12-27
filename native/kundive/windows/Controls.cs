using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Windows.Automation;

namespace KunDive
{
    // UIA handles never cross the helper boundary. A control reference is
    // valid only in one observation of its selected top-level HWND.
    internal sealed class DesktopControl
    {
        readonly AutomationElement node;
        readonly int[] runtimeId;
        readonly string automationId, role, label;
        readonly bool enabled;
        readonly ToggleState? toggle;
        readonly string[] actions;
        internal readonly Rectangle Bounds;

        DesktopControl(AutomationElement node, Rectangle bounds, string role, string label, string automationId,
            bool enabled, ToggleState? toggle, List<string> actions)
        {
            this.node = node;
            runtimeId = node.GetRuntimeId();
            if (runtimeId == null || runtimeId.Length == 0) throw new Failure("changed");
            Bounds = bounds;
            this.role = role;
            this.label = label;
            this.automationId = automationId;
            this.enabled = enabled;
            this.toggle = toggle;
            this.actions = actions.ToArray();
        }

        internal object View(int index)
        {
            if (Allows("press") && toggle.HasValue && toggle.Value != ToggleState.Indeterminate)
                return new { @ref = index + 1, role, label, enabled, actions, toggle = this.toggle.Value == ToggleState.On };
            return new { @ref = index + 1, role, label, enabled, actions };
        }
        internal bool Allows(string action) => enabled && actions.Contains(action);
        internal bool Actionable => enabled && actions.Length > 0;

        internal bool Matches(DesktopControl other, bool after)
        {
            // Runtime IDs can be reused. Also re-evaluate membership in the same
            // tree, label, role, automation id, bounds, state and action support.
            return runtimeId.SequenceEqual(other.runtimeId) && Automation.Compare(node, other.node) &&
                automationId == other.automationId && role == other.role && label == other.label &&
                Bounds == other.Bounds && enabled == other.enabled && actions.SequenceEqual(other.actions) &&
                (after || toggle == other.toggle);
        }

        static readonly HashSet<ControlType> Included = new HashSet<ControlType> {
            ControlType.Edit, ControlType.CheckBox, ControlType.Button, ControlType.RadioButton, ControlType.Hyperlink,
            ControlType.TabItem, ControlType.MenuItem, ControlType.ComboBox, ControlType.Slider, ControlType.TreeItem,
            ControlType.ListItem, ControlType.SplitButton
        };

        static DesktopControl Describe(AutomationElement node, DesktopWindow target)
        {
            var info = node.Cached;
            var type = info.ControlType;
            if (info.ProcessId != target.Pid) throw new Failure("scope");
            if (info.IsPassword || type == ControlType.Window) throw new Failure("unsafe");
            if (!Included.Contains(type) || info.IsOffscreen) return null;
            var rect = info.BoundingRectangle;
            if (rect.IsEmpty || !(rect.Width > 0 && rect.Height > 0 &&
                rect.Left >= target.Bounds.Left && rect.Right <= target.Bounds.Right &&
                rect.Top >= target.Bounds.Top && rect.Bottom <= target.Bounds.Bottom)) return null;
            var bounds = Rectangle.FromLTRB((int)Math.Floor(rect.Left), (int)Math.Floor(rect.Top),
                (int)Math.Ceiling(rect.Right), (int)Math.Ceiling(rect.Bottom));
            var key = info.AutomationId ?? "";
            // Name is UIA's accessible label. Never request ValuePattern.Value
            // or TextPattern during discovery. Rejected nodes produce no data.
            string label = node.Current.Name ?? "";
            if (DesktopPolicy.Sensitive(label) || DesktopPolicy.Sensitive(key)) throw new Failure("unsafe");
            if (string.IsNullOrWhiteSpace(label) || label.Length > 80) return null;
            var actions = new List<string>();
            ToggleState? toggle = null;
            if (info.IsEnabled && !DesktopPolicy.Dangerous(key) && !DesktopPolicy.Dangerous(label)) {
                if (type == ControlType.Edit) {
                    if (info.IsKeyboardFocusable) actions.Add("focus");
                    if (node.TryGetCurrentPattern(ValuePattern.Pattern, out object raw) &&
                        !((ValuePattern)raw).Current.IsReadOnly) actions.Add("setText");
                } else if ((type == ControlType.CheckBox || type == ControlType.Button) &&
                           DesktopPolicy.SafeToggle(label) &&
                           node.TryGetCurrentPattern(TogglePattern.Pattern, out object raw)) {
                    toggle = ((TogglePattern)raw).Current.ToggleState;
                    if (toggle != ToggleState.Indeterminate) actions.Add("press");
                }
            }
            return new DesktopControl(node, bounds, type.ProgrammaticName, label, key, info.IsEnabled, toggle, actions);
        }

        static CacheRequest Properties()
        {
            var request = new CacheRequest { TreeScope = TreeScope.Element };
            foreach (var property in new[] {
                AutomationElement.ControlTypeProperty, AutomationElement.ProcessIdProperty,
                AutomationElement.IsPasswordProperty, AutomationElement.IsEnabledProperty,
                AutomationElement.IsKeyboardFocusableProperty, AutomationElement.IsOffscreenProperty,
                AutomationElement.AutomationIdProperty, AutomationElement.BoundingRectangleProperty
            }) request.Add(property);
            return request;
        }

        internal static AutomationElement Root(DesktopWindow target)
        {
            var root = AutomationElement.FromHandle(target.Handle);
            var info = root.Current;
            // UIA exposes HWND as a signed 32-bit integer even on 64-bit Windows.
            if (info.ProcessId != target.Pid || info.NativeWindowHandle == 0 ||
                info.NativeWindowHandle != unchecked((int)target.Handle.ToInt64()) ||
                info.IsOffscreen || !info.IsEnabled || info.IsPassword) throw new Failure("changed");
            return root;
        }

        internal static List<DesktopControl> Scan(DesktopWindow target, AutomationElement root)
        {
            var elapsed = Stopwatch.StartNew();
            if (!Automation.Compare(root, Root(target))) throw new Failure("changed");
            var result = new List<DesktopControl>();
            var request = Properties();
            var walker = TreeWalker.ControlViewWalker;
            var queue = new Queue<AutomationElement>();
            queue.Enqueue(root);
            int traversed = 0;
            // Never FindAll the whole desktop or an unbounded document. A scan
            // that hits a limit must not be reported as a complete, safe tree.
            while (queue.Count > 0) {
                var parent = queue.Dequeue();
                for (var child = walker.GetFirstChild(parent, request); child != null;
                    child = walker.GetNextSibling(child, request)) {
                    if (++traversed > DesktopPolicy.Limit) throw new Failure("limit");
                    if (elapsed.ElapsedMilliseconds >= 4000) throw new Failure("timeout");
                    var control = Describe(child, target);
                    if (control != null) result.Add(control);
                    queue.Enqueue(child);
                }
            }
            if (!Automation.Compare(root, Root(target))) throw new Failure("changed");
            return result;
        }

#if KUNDIVE_M3_ACCEPTED
        // The full tree scan may have spent seconds visiting siblings after
        // this edit. Refresh it again before using a pattern, including readback.
        void CheckNode(DesktopWindow target)
        {
            target.Verify();
            var fresh = Describe(node.GetUpdatedCache(Properties()), target);
            if (fresh == null || !Matches(fresh, false)) throw new Failure("changed");
        }

        internal void Perform(DesktopWindow target, string action, string text, Action validate)
        {
            if (!Allows(action) || node.Current.IsPassword || !node.Current.IsEnabled) throw new Failure("unsafe");
            void BeforeAction()
            {
                CheckNode(target);
                target.Verify();
                validate();
            }
            if (action == "focus") {
                BeforeAction();
                node.SetFocus();
            } else if (action == "setText" && DesktopPolicy.ValidText(text)) {
                var value = (ValuePattern)node.GetCurrentPattern(ValuePattern.Pattern);
                if (value.Current.IsReadOnly) throw new Failure("changed");
                BeforeAction();
                value.SetValue(text);
            } else if (action == "press" && DesktopPolicy.SafeToggle(label)) {
                var button = (TogglePattern)node.GetCurrentPattern(TogglePattern.Pattern);
                if (button.Current.ToggleState != toggle) throw new Failure("changed");
                BeforeAction();
                button.Toggle();
            } else throw new Failure("unsafe");
        }

        internal bool Verified(DesktopWindow target, DesktopControl after, string action, string text, Action validate)
        {
            after.CheckNode(target);
            validate();
            if (action == "focus") {
                if (!Takeover.InFront(target) || !after.node.Current.HasKeyboardFocus) return false;
                var focused = AutomationElement.FocusedElement;
                return focused != null && Automation.Compare(focused, after.node) && Takeover.InFront(target);
            }
            if (action == "press") return toggle.HasValue && after.toggle.HasValue && after.toggle != toggle;
            // Never query the focused element for a value. Only read the same
            // revalidated, non-password edit after its explicitly approved write.
            if (action != "setText") return false;
            var value = (ValuePattern)after.node.GetCurrentPattern(ValuePattern.Pattern);
            if (value.Current.IsReadOnly || after.node.Current.IsPassword) throw new Failure("unsafe");
            validate();
            return DesktopPolicy.ExactText(text, value.Current.Value);
        }
#endif
    }
}
