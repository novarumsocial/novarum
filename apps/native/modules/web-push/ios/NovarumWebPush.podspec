# Linked into the app (the patched expo-callkit-telecom uses it) and the notification extension (targets/)
Pod::Spec.new do |s|
  s.name = 'NovarumWebPush'
  s.version = '1.0.0'
  s.summary = 'Decrypts the pushes homeservers send to iPhones'
  s.homepage = 'https://novarum.me'
  s.license = { :type => 'See LICENSE' }
  s.author = 'Novarum'
  s.source = { :git => 'https://github.com/novarumsocial/novarum.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.source_files = '**/*.swift'
end
