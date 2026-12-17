(comment) @comment
(string) @string
(template_string) @string
(number) @number
(regex) @string.regex
[(true) (false) (null) (undefined)] @constant
(type_identifier) @type
(predefined_type) @type.builtin
(property_identifier) @property
(function_declaration name: (identifier) @function)
(method_definition name: (property_identifier) @function.method)
(call_expression function: (identifier) @function)
["import" "export" "from" "default" "as" "function" "class" "interface"
 "type" "extends" "implements" "const" "let" "var" "return" "throw" "try"
 "catch" "finally" "if" "else" "while" "for" "of" "in" "new" "async"
 "await" "switch" "case" "break" "continue" "static" "readonly"] @keyword
