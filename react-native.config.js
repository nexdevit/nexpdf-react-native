module.exports = {
  dependency: {
    platforms: {
      android: { packageImportPath: 'import com.nexpdf.rn.NexPdfPackage;', packageInstance: 'new NexPdfPackage()' },
      ios: { podspecPath: __dirname + '/nexpdf-react-native.podspec' },
    },
  },
};
