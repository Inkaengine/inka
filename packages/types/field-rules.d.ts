/**
 * Field rules (`schemaEnhancer.fieldRules`): show, hide, change, refuse or
 * advise on a field by what the block, its parent and the page hold.
 *
 * Keys of a `when` are field paths: `field`, `../field` (the parent block),
 * `/field` (the page), `field.0.sub` (into a value), and the virtual fields
 * `@index`, `<field>@styles`, `<field>@chars`, `<field>@words`,
 * `@stylesBefore`, `@stylesAfter`, `@typesBefore`, `@typesAfter`.
 */
import type { FieldDef } from './schema';

/** An operand naming another field instead of a literal. */
export interface FieldReference {
  /** A path, in the same grammar as a `when` key. */
  field: string;
  times?: number;
  plus?: number;
}

export type Operand<T> = T | FieldReference;

export type Scalar = string | number | boolean | null;

export interface RegexOperand {
  pattern: string;
  flags?: string;
}

/**
 * The operators. Each works on some surfaces only (string, number, boolean,
 * array) and throws on another, so a mis-authored rule fails loudly.
 */
export interface ConditionOperators {
  is?: Operand<Scalar | Scalar[]>;
  isNot?: Operand<Scalar | Scalar[]>;
  isSet?: boolean;
  isNotSet?: boolean;
  /** A single-valued field's value is in the set. */
  oneOf?: Scalar[];
  notOneOf?: Scalar[];
  /** Substring (string surface) or membership (array surface). */
  contains?: Operand<Scalar>;
  notContains?: Operand<Scalar>;
  /** A multi-valued field shares any of these. */
  containsAny?: Scalar[];
  notContainsAny?: Scalar[];
  containsAll?: Scalar[];
  notContainsAll?: Scalar[];
  regex?: string | RegexOperand;
  notRegex?: string | RegexOperand;
  /** Compare (number surface) or count (array surface). */
  gt?: Operand<number>;
  gte?: Operand<number>;
  lt?: Operand<number>;
  lte?: Operand<number>;
  /** Narrow a list to its first item in this set; the other operators then apply to it. */
  firstOf?: string[];
}

/** A bare value is shorthand for `{ is: value }`. */
export type Condition = ConditionOperators | Scalar;

/** Every entry must hold (AND). */
export type When = Record<string, Condition>;

export interface FieldRuleObject {
  when?: When;
  /** Add or change the field's definition; on a `typeRule`, the item's block type. */
  set?: Partial<FieldDef> | string;
  /** When `when` doesn't hold: `false` hides the field, a definition changes it. */
  else?: false | Partial<FieldDef>;
  /** Refuse the value: the field goes red and the save is blocked. */
  error?: string;
  /** Say something, without blocking the save. May hold markdown links. */
  warning?: string;
}

/**
 * A field's rule: `false` always hides it, an object is one rule, a list is a
 * switch whose first matching entry wins (a bare `false` in it is a catch-all hide).
 */
export type FieldRule = false | FieldRuleObject | Array<FieldRuleObject | false>;

export type FieldRules = Record<string, FieldRule>;
