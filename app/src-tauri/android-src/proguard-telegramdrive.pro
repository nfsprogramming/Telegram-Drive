# Called by name from Rust, so the release build must not rename or remove them.
-keep class com.nfsprogramming.telegramdrive.FolderScanner { *; }
-keep class com.nfsprogramming.telegramdrive.FileResolver { *; }
-keep class com.nfsprogramming.telegramdrive.TransferService { *; }
