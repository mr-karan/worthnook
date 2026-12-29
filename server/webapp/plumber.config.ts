const look = ["paint", "type", "radius", "elevation"];
/** Holds other things. The page decides how wide it is, how it lays them out and the room around them. */
const placed = { own: look };
/** One height, from its size. The page decides how wide it is. */
const control = { own: [...look, "padding", "height"] };
/** Draws nothing itself, or takes its look from the element it renders. */
const unstyled = { own: [] };

export default {
  css: "src/index.css",
  decisions: {
    // original.css holds the values. index.css names them for Tailwind, so every look can change them.
    type: { from: ["css:src/original.css#--text-*", "css:src/original.css#--font-*", "css:src/original.css#--leading-*", "css:src/index.css#--text-*", "css:src/index.css#--font-*"] },
    radius: { from: ["css:src/index.css#--radius-*", "css:src/original.css#--corner-*"] },
    elevation: { from: ["css:src/original.css#--shadow-*", "css:src/index.css#--shadow-*", "css:src/original.css#--lift-*"] },
    motion: { from: ["css:src/original.css#--motion*", "css:src/original.css#--ease-*", "css:src/original.css#--default-transition-*", "css:src/index.css#--default-transition-*"] },
    spacing: { from: ["css:src/original.css#--spacing*", "css:src/index.css#--spacing-*"] },
    color: { from: ["css:src/index.css#--color-*", "css:src/original.css#--scrim"] },
    z: { from: ["css:src/original.css#--z-index-*"] },
  },
  components: {
    from: "@/components/ui",
    contracts: {
      Alert: placed, AlertDescription: placed, CardContent: placed, CardFooter: placed, Checkbox: placed,
      DialogContent: placed, DialogFooter: placed, DialogHeader: placed, Empty: placed, EmptyContent: placed, FieldContent: placed, FieldGroup: placed,
      InputGroupAddon: placed, ItemActions: placed, ItemContent: placed, ItemGroup: placed, ItemMedia: placed,
      PopoverContent: placed, RadioGroup: placed, SelectTrigger: placed, SheetContent: placed, SheetHeader: placed,
      TableCell: placed, TabsList: placed, ToggleGroup: placed,
      Input: control, InputGroup: control, NativeSelect: control, Textarea: control,
      // Takes the shape of what it stands in for.
      Skeleton: { own: ["paint"] },
      AlertDialogTrigger: unstyled, Collapsible: unstyled, CollapsibleContent: unstyled, CollapsibleTrigger: unstyled,
      PopoverTrigger: unstyled, TooltipTrigger: unstyled,
    },
  },
  habits: [
    "hover-gate", "focus-outline", "transition-named", "no-ease-in", "logical-inline", "viewport-dynamic", "safe-area-fallback",
    "overflow-clip", "overscroll-contain", "tracking-em", "composited-motion", "reduced-motion-fade", "font-metrics", "real-quotes",
    "color-scheme",
  ],
};
