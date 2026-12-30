/**
 * Words that carry no term of their own, for the speech term list read from task titles (user-terms.ts).
 */
// Words that carry no term of their own; a technical word is kept even when it is common.
export const STOP: ReadonlySet<string> = new Set(('the a an and or of to in on for with is are was were be been by at as it its this that these those ' +
  'from not no via vs into out up all one two can how why what when which who will would should could may might must do does ' +
  'did done have has had i you he she we they me my your our their them us if then than so but also only just more most less ' +
  'very any some each every other such same new old here there now get got make made use used using see let like need want ' +
  'know think go going come back over under about after before again still even yes ok okay please thanks http https www com').split(' '))
